// 同期用 API サーバー（Cloudflare Workers で動かす）
// 手元: npm start（中身は wrangler dev）→ http://localhost:3000 。保存先は手元用の D1（.wrangler フォルダの中）
// 初めて動かす前と、server/migrations に SQL を足したあとは、npm run db:migrate で手元の D1 に表を作る
// 設定は wrangler.jsonc。型の間違い探しは npm run typecheck、API のテストは npm test（test/server.test.ts）で行う
// main に push すると、GitHub Actions（.github/workflows/deploy-server.yml）が型チェックとテストのあとに Cloudflare Workers にデプロイする
// 手元からは npm run deploy で同じことができる
import { Hono } from 'hono';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';

// 受け取るデータの上限（128KB）。画面は素材のアイコンを送らないので、目標が多くても足りる大きさ
const MAX_BODY = 128 * 1024;

// 保存する同期コードの数の上限。だれでも送れるので、でたらめなコードで送られ続けてもデータベースが満杯にならないようにする
// 最大で 1,000 × 128KB ＝ 約 128MB（D1 の無料枠は 1 つのデータベースにつき 500MB）
const MAX_CODES = 1000;

// この日数のあいだ送られてこなかった同期コードは、毎日の掃除（下の scheduled）で消す
// 使わなくなったデータをサーバーに残さないため。消えると、MAX_CODES の枠も空く
const KEEP_DAYS = 180;

// このサーバーを呼んでよいページの場所（オリジン = プロトコル + ホスト名 + ポート番号）
// ブラウザは、別のオリジンのサーバーへの通信を、サーバーが許可したときだけ通す（CORS）
// 公開ページ（GitHub Pages）と、画面の開発用サーバー（npm run dev）。オリジンにはパス（/gbf-tracker/）は含まない
const ALLOWED_ORIGINS = ['https://syugo1142.github.io', 'http://localhost:5173'];

// 同期コード: パソコンとスマホで同じデータを使うための合言葉
// 知られると読み書きされてしまうので、推測できない長さ（英数字と - _ だけの 32〜64 文字）に限る
const CODE_PATTERN = /^[A-Za-z0-9_-]{32,64}$/;

// D1 には同期コードそのものではなく、そのハッシュを保存する（データベースが漏れても、同期コードは分からないようにするため）
// ハッシュは、同じ入力からはいつも同じ値になり、値から元の入力には戻せない計算。届いた同期コードのハッシュを計算して行を探す
// パスワードの保存には、わざと遅い計算（bcrypt や Argon2）を使う。人が決めるパスワードは短く、総当たりで当てられるため
// 同期コードはでたらめな 32 バイト（256 ビット）で総当たりできないので、速い SHA-256 で十分
// 前に保存した行（同期コードがそのまま入っている行）と見分けられるよう、先頭に「sha256:」を付ける（同期コードには : を使わない）
const HASH_PREFIX = 'sha256:';

async function hashCode(code: string): Promise<string> {
  // crypto.subtle は、Workers とブラウザに入っている暗号の機能。結果はバイトの並びなので、16 進数の文字（64 文字）にする
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  return HASH_PREFIX + [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 1 回の掃除で、ハッシュに書き換える行の数の上限。残りは次の日に書き換える
// 無料プランでは、1 回の呼び出しで D1 に送れる問い合わせの数に上限（50）があるため
// 1 行につき batch を 1 回送り（batch は中の SQL がいくつでも 1 回と数える）、掃除のほかの問い合わせ 2 回と合わせて 22 回にする
const MIGRATE_PER_RUN = 20;

// ---------- 競合を見つける（楽観的ロック） ----------
// 2台の端末が同じデータを別々に書き換えて送ると、あとから送ったほうが、先に送られたデータを黙って消してしまう（ロストアップデート）
// そこで端末は、最後に取ってきた・送ったときのデータの「版」を一緒に送り、サーバーは今の版と同じときだけ上書きする
// 「ほかの端末とぶつかることは少ない」と考えて、先に場所を押さえる（ロック）のではなく、送ってきたときに確かめるので「楽観的」と呼ぶ
// HTTP の決まり（RFC 9110 の条件付きリクエスト）に合わせる:
// - 版は ETag というヘッダーで返す。ここでは、保存した日時（updated_at）を " で囲んだもの（例: "2026-12-12T14:58:34.012Z"）
// - 送るときに、If-Match: <ETag>（この版のときだけ上書きして）か、If-None-Match: *（まだデータがないときだけ作って）を付ける
// - 条件に合わなければ 412（Precondition Failed。前提の条件が満たされない）で断り、今の版を返す
//   端末は、上書きしてよいかを使う人に聞いてから、返ってきた版を付けて送り直す
function etagOf(updatedAt: string): string {
  return `"${updatedAt}"`;
}

// 保存する日時の形（toISOString の形）。If-Match の版がこの形でなければ、どの版とも合わない
const TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// 新しく保存する日時。上書きするときは、版が必ず変わるように、前の版より後にする
// （同じミリ秒に続けて送られると、日時が同じになり、版が変わらなくなるため）
function nextUpdatedAt(previous?: string): string {
  const now = Date.now();
  return new Date(previous === undefined ? now : Math.max(now, Date.parse(previous) + 1)).toISOString();
}

// Workers では、メモリの中身はリクエストのたびに消えることがある。そのため保存は D1 に行う
// Env は wrangler.jsonc から wrangler types で作った型（server/worker-configuration.d.ts）。DB が D1 を指す
// Variables は、middleware が c.set で入れ、あとの処理が c.get で取り出す値の型。key は、同期コードのハッシュ（D1 の code の列に入れる値）
type AppEnv = { Bindings: Env; Variables: { key: string } };
const app = new Hono<AppEnv>();

// 届いたリクエストを表示する Hono の logger() は使わない
// 同じこと（メソッド・パス・返事の番号）は、手元では wrangler dev が、公開中は Cloudflare（npx wrangler tail や Cloudflare の画面）が表示するため
// （前は URL に同期コード（合言葉）を入れていて、logger() がそれをそのままログに書いてしまっていた）

// 暗号化されない http:// のリクエストは断る（同期コードとデータが、途中で盗み見られないようにするため）
// https:// に転送（リダイレクト）はしない。転送しても、最初のリクエストで同期コードはもう流れてしまっているため
// 手元（npm start）は http://localhost で動かすので、localhost と 127.0.0.1 だけは通す
app.use(async (c, next) => {
  const url = new URL(c.req.url);
  if (url.protocol === 'http:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    return c.json({ error: 'https required' }, 400);
  }
  await next();
});

// /api/ で始まるリクエストに、CORS の許可の返事を付ける
// PUT・DELETE や、JSON・Authorization ヘッダーを送るときは（同期の API はすべて当たる）、
// ブラウザが先に OPTIONS で「送ってよいか」を聞いてくる（プリフライト）。それにもここで答える
// 同期コードを確かめる middleware（下の /api/sync）より先に登録する。後にすると、同期コードがなくて断るときの返事に許可が付かず
// 画面が理由を読めないうえ、同期コードの付かないプリフライトまで断ってしまう
app.use(
  '/api/*',
  cors({
    origin: ALLOWED_ORIGINS,
    allowMethods: ['GET', 'PUT', 'DELETE'],
    // ここにないヘッダーは、ブラウザが別のオリジンに送らない。Authorization は同期コード、If-Match・If-None-Match は版の条件を送るヘッダー
    allowHeaders: ['Content-Type', 'Authorization', 'If-Match', 'If-None-Match'],
    // ここにない返事のヘッダーは、別のオリジンの画面から読めない（Content-Type などの決まったものを除く）。ETag は版を返すヘッダー
    exposeHeaders: ['ETag'],
  }),
);

app.get('/api/hello', (c) => c.json({ message: 'hello' }));

// 同期の API（/api/sync）は、先に Authorization ヘッダーから同期コードを取り出し、形を確かめる
// 同期コードを URL に入れないのは、URL はログや閲覧の履歴に残りやすいため（Cloudflare のログでも、Authorization ヘッダーの中身は伏せられる）
// 送り方は「Authorization: Bearer <同期コード>」。Bearer は、持っている人なら使える合言葉（トークン）を送るときの決まった書き方（RFC 6750）
app.use('/api/sync', async (c, next) => {
  // 「Bearer」の大文字・小文字は区別しない決まりなので、i を付ける。( ) で囲んだところ（[1]）が同期コード
  const code = /^Bearer +(\S+)$/i.exec(c.req.header('Authorization') ?? '')?.[1];
  // 同期コードがなければ 401（だれのデータか分からない）。401 には、どう送ればよいか（WWW-Authenticate）を付ける決まり
  if (!code) return c.json({ error: 'code required' }, 401, { 'WWW-Authenticate': 'Bearer' });
  // 形が違えば 400（リクエストの間違い）
  if (!CODE_PATTERN.test(code)) return c.json({ error: 'invalid code' }, 400);
  const key = await hashCode(code);
  // 【移す間だけ】同期コードがそのまま入った前の行があれば、ここでハッシュに書き換える（すべて移し終えたら消す）
  // OR IGNORE: ハッシュの行がもうあって書き換えられないときは、何もしない（エラーにしない）。残った前の行は、毎日の掃除で消える
  await c.env.DB.prepare('UPDATE OR IGNORE sync SET code = ? WHERE code = ?').bind(key, code).run();
  c.set('key', key);
  await next();
  // 同期の返事は、ブラウザに覚えさせない（no-store）。だれかのデータが端末に残らないようにし、
  // ETag を付けた返事を、ブラウザが版の確かめ（If-None-Match）に使い回さないようにするため
  c.header('Cache-Control', 'no-store');
});

// 保存してあるデータを返す
app.get('/api/sync', async (c) => {
  // ? の場所に bind の値が入る。値を SQL の文に直接つなげないので、変な値が来ても SQL として実行されない（SQL インジェクション対策）
  const row = await c.env.DB
    .prepare('SELECT data, updated_at FROM sync WHERE code = ?')
    .bind(c.get('key'))
    .first<{ data: string; updated_at: string }>();
  if (!row) return c.json({ error: 'not found' }, 404);
  // data は保存するときに JSON か確かめた文字列なので、読み直さずにそのまま返事に入れる
  // （大きな JSON を読み直すと計算に時間がかかり、無料枠の上限 10 ミリ秒を超えるおそれがあるため）
  return c.body(`{"data":${row.data},"updatedAt":${JSON.stringify(row.updated_at)}}`, 200, {
    'Content-Type': 'application/json; charset=UTF-8',
    ETag: etagOf(row.updated_at),
  });
});

// 保存できたときの返事。新しい版を、ETag と updatedAt（画面に日時を出すため）で返す
function saved(c: Context<AppEnv>, updatedAt: string): Response {
  return c.json({ updatedAt }, 200, { ETag: etagOf(updatedAt) });
}

// 版の条件に合わなかったときの返事（412）。データがあれば、今の版を返す（端末が、上書きしてよいか聞いてから送り直せるように）
async function preconditionFailed(c: Context<AppEnv>): Promise<Response> {
  const row = await c.env.DB
    .prepare('SELECT updated_at FROM sync WHERE code = ?')
    .bind(c.get('key'))
    .first<{ updated_at: string }>();
  if (!row) return c.json({ error: 'precondition failed' }, 412);
  return c.json({ error: 'precondition failed', updatedAt: row.updated_at }, 412, { ETag: etagOf(row.updated_at) });
}

// 送られてきたデータを保存する。版の条件（If-Match か If-None-Match）に合うときだけ（上の「競合を見つける」）
app.put(
  '/api/sync',
  // 大きすぎるデータは読む前に断る。413 は「大きすぎる」のステータスコード
  bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: 'too large' }, 413) }),
  async (c) => {
    const text = await c.req.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return c.json({ error: 'invalid json' }, 400);
    }
    // 画面の保存データはオブジェクト（{ ... }）なので、それ以外は断る
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return c.json({ error: 'invalid data' }, 400);
    }
    const key = c.get('key');
    const ifMatch = c.req.header('If-Match');
    const ifNoneMatch = c.req.header('If-None-Match');
    if (ifMatch !== undefined && ifNoneMatch !== undefined) {
      return c.json({ error: 'use only one of If-Match and If-None-Match' }, 400);
    }

    // If-Match: 端末が知っている版のときだけ上書きする
    if (ifMatch !== undefined) {
      // " で囲んだ版 1 つだけを受け付ける（* や、いくつも並べる書き方は、この画面では使わないので受け付けない）
      const base = /^"(.*)"$/.exec(ifMatch.trim())?.[1];
      if (base === undefined) return c.json({ error: 'invalid If-Match' }, 400);
      if (!TIME_PATTERN.test(base)) return preconditionFailed(c);
      const updatedAt = nextUpdatedAt(base);
      // 版を比べることと書き換えることを、1 つの SQL で行う（WHERE に今の版を入れる）
      // SELECT で版を確かめてから UPDATE すると、その間にほかの端末が書き換えたときに見落とすため
      const result = await c.env.DB
        .prepare('UPDATE sync SET data = ?, updated_at = ? WHERE code = ? AND updated_at = ?')
        .bind(text, updatedAt, key, base)
        .run();
      // 書き換えた行がなければ、版が違うか、データがない
      if (result.meta.changes === 0) return preconditionFailed(c);
      return saved(c, updatedAt);
    }

    // If-None-Match: * は、まだデータがないときだけ作る（この端末が、サーバーの版をまだ知らないとき）
    if (ifNoneMatch !== undefined) {
      if (ifNoneMatch.trim() !== '*') return c.json({ error: 'invalid If-None-Match' }, 400);
      if (await c.env.DB.prepare('SELECT 1 FROM sync WHERE code = ?').bind(key).first()) return preconditionFailed(c);
      // 新しい同期コードなので、保存してある数を数え、上限に達していたら 503（今は受け付けられない）で断る
      const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM sync').first<number>('n');
      if ((count ?? 0) >= MAX_CODES) return c.json({ error: 'full' }, 503);
      const updatedAt = nextUpdatedAt();
      // ON CONFLICT ... DO NOTHING: 確かめたあとに、ほかの端末が同じ同期コードで作っていたら、何もしない
      const result = await c.env.DB
        .prepare('INSERT INTO sync (code, data, updated_at) VALUES (?, ?, ?) ON CONFLICT (code) DO NOTHING')
        .bind(key, text, updatedAt)
        .run();
      if (result.meta.changes === 0) return preconditionFailed(c);
      return saved(c, updatedAt);
    }

    // 【古い画面のため】版の条件のない PUT は、前と同じように上書きする（条件を付けない、前の画面を開いたままの端末のため）
    // 画面が条件を付けるようになり、前の画面がブラウザから消えたら、428（Precondition Required。条件を付けて）で断るようにする
    // 新しい同期コードのときだけ、保存してある数を数え、上限に達していたら 503（今は受け付けられない）で断る
    // 今あるコードの上書きは、上限に達していても受け付ける
    // （同時に送られると上限を少し超えることがあるが、満杯を防ぐ目的には十分）
    const exists = await c.env.DB.prepare('SELECT 1 FROM sync WHERE code = ?').bind(key).first();
    if (!exists) {
      const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM sync').first<number>('n');
      if ((count ?? 0) >= MAX_CODES) return c.json({ error: 'full' }, 503);
    }
    const updatedAt = nextUpdatedAt();
    // その同期コードの行がなければ足し（INSERT）、あれば中身を書き換える（ON CONFLICT ... DO UPDATE）
    // excluded は「足そうとした行」を指す
    await c.env.DB
      .prepare(
        `INSERT INTO sync (code, data, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (code) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
      )
      .bind(key, text, updatedAt)
      .run();
    return saved(c, updatedAt);
  },
);

// 保存してあるデータを消す（使う人が、自分のデータをサーバーに残したくないとき）
// 消すときは版を確かめない。サーバーのデータを消しても、それぞれの端末のデータは残るため
app.delete('/api/sync', async (c) => {
  const result = await c.env.DB.prepare('DELETE FROM sync WHERE code = ?').bind(c.get('key')).run();
  // meta.changes は、消した行の数。0 なら、その同期コードのデータはもともとなかった
  if (result.meta.changes === 0) return c.json({ error: 'not found' }, 404);
  return c.json({ deleted: true });
});

// メニューにないリクエストには 404 を返す
app.notFound((c) => c.json({ error: 'not found' }, 404));

// 思わぬエラー（D1 につながらないなど）のときは、中身を見せずに 500（サーバーの間違い）を返す。詳しいことはログに出す
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: 'server error' }, 500);
});

// Workers は、ここで渡したものを呼んでくれる。待つ番号（ポート）は Cloudflare が決める
// fetch: リクエストが届いたとき（中身は Hono の app）
// scheduled: wrangler.jsonc の triggers.crons に書いた時間になったとき（Cron Triggers）
export default {
  fetch: app.fetch,
  async scheduled(controller, env) {
    // scheduledTime は、動くはずだった時間（1970 年からのミリ秒）。そこから KEEP_DAYS 日前より古いものを消す
    // updated_at は同じ形の ISO 形式（2026-11-02T03:04:05.000Z）なので、文字列のまま大きさを比べられる
    const before = new Date(controller.scheduledTime - KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const result = await env.DB.prepare('DELETE FROM sync WHERE updated_at < ?').bind(before).run();
    console.log(`${before} より前に送られた同期コードを ${result.meta.changes} 件消しました`);

    // 【移す間だけ】同期コードがそのまま入った前の行を、ハッシュに書き換える（アクセスのない行も移すため。すべて移し終えたら消す）
    // LIKE の % は「何文字でもよい」。sha256: で始まらない行が、前の行
    const { results } = await env.DB
      .prepare(`SELECT code FROM sync WHERE code NOT LIKE '${HASH_PREFIX}%' LIMIT ?`)
      .bind(MIGRATE_PER_RUN)
      .all<{ code: string }>();
    const update = env.DB.prepare('UPDATE OR IGNORE sync SET code = ? WHERE code = ?');
    const remove = env.DB.prepare('DELETE FROM sync WHERE code = ?');
    for (const { code } of results) {
      // 書き換えられなかった（ハッシュの行がもうある）ときは、前の行のほうが古いので消す
      // batch は、渡した SQL を順に、まとめて 1 回で D1 に送る
      await env.DB.batch([update.bind(await hashCode(code), code), remove.bind(code)]);
    }
    // 同期コードそのものはログに出さず、数だけ出す
    console.log(`同期コードがそのまま入った行を ${results.length} 件、ハッシュに書き換えました`);
  },
} satisfies ExportedHandler<Env>;
