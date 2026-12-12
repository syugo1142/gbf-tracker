// 同期サーバー（server/server.ts）の自動テスト。npm test で動かす
// テストの道具は Node.js に入っている node:test と node:assert を使う（部品を増やさないため）
// サーバーは wrangler の createTestHarness で、本番と同じ Workers の仕組み（workerd）の上で動かす
// D1 はテスト用にその場で作られ、手元の開発用のデータ（.wrangler フォルダ）には触らない
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createTestHarness } from 'wrangler';

// テストで使う D1 の型。ここで使う機能（prepare・bind・run・first・all）だけを書く
type Env = {
  DB: {
    prepare(sql: string): {
      bind(...values: unknown[]): {
        run(): Promise<unknown>;
        first<T>(column?: string): Promise<T | null>;
        all<T>(): Promise<{ results: T[] }>;
      };
      first<T>(column?: string): Promise<T | null>;
    };
  };
};

const server = createTestHarness({ workers: [{ configPath: './wrangler.jsonc' }] });
// リクエストは worker.fetch で送る。server.fetch は中で http に中継するので、https の URL もサーバーには http で届いてしまう
const worker = server.getWorker<Env>();
let env: Env;

// 画面と同じ作り方（でたらめな 32 バイトを base64url にした 43 文字）で同期コードを作る
function newCode(): string {
  return randomBytes(32).toString('base64url');
}

// D1 の code の列に入る値（同期コードのハッシュ）。サーバーとは別に、Node.js の crypto で計算する
// サーバーの計算をそのまま使わずに書き直すのは、サーバーが間違えたときに、テストも同じように間違えないようにするため
function keyOf(code: string): string {
  return 'sha256:' + createHash('sha256').update(code).digest('hex');
}

// D1 の code の列の値をすべて取り出す
async function storedKeys(): Promise<string[]> {
  const { results } = await env.DB.prepare('SELECT code FROM sync ORDER BY code').bind().all<{ code: string }>();
  return results.map((r) => r.code);
}

// 同期の API に送る。同期コードは URL ではなく、Authorization ヘッダーで送る（Authorization: Bearer <同期コード>）
// / で始まる URL は、手元のテスト用サーバー（http://127.0.0.1:番号）に送られる
// 127.0.0.1 は手元なので、http を断る仕組みには当たらない
// init はテストで使う形（メソッド・ヘッダー・文字の本文）だけにする（Node.js の RequestInit 型は、テストの道具の型と合わないため）
function sync(code: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) {
  return worker.fetch('/api/sync', { ...init, headers: { ...init?.headers, Authorization: `Bearer ${code}` } });
}

// 送る（PUT）。版の条件（If-Match・If-None-Match）は headers で付ける
function put(code: string, body: string, headers: Record<string, string> = {}) {
  return sync(code, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body });
}

// 今の版を確かめてから送る（画面で、上書きしてよいと答えたときと同じ送り方）
// データがあれば If-Match に今の版（ETag）を、なければ If-None-Match: * を付ける
async function save(code: string, body: string) {
  const etag = (await sync(code)).headers.get('ETag');
  return put(code, body, etag ? { 'If-Match': etag } : { 'If-None-Match': '*' });
}

// すべてのテストの前に1回だけ: サーバーを起動し、D1 に表を作る（server/migrations の SQL を当てる）
before(async () => {
  await server.listen();
  await worker.applyD1Migrations('DB');
  env = await worker.getEnv();
});

// テストごとに表を空にする。前のテストのデータが、次のテストの結果に混ざらないようにするため
beforeEach(async () => {
  await env.DB.prepare('DELETE FROM sync').bind().run();
});

// すべてのテストが終わったら、サーバーを止める（止めないと、テストが終わらない）
after(async () => {
  await server.close();
});

describe('保存と取り出し', () => {
  test('送ったデータを、同じ同期コードで取ってこられる', async () => {
    const code = newCode();
    const data = { goals: [{ name: '十天衆' }], owned: { 'ダマスカス骸晶': 3 } };

    const res = await save(code, JSON.stringify(data));
    assert.equal(res.status, 200);
    const { updatedAt } = (await res.json()) as { updatedAt: string };

    const got = await sync(code);
    assert.equal(got.status, 200);
    assert.deepEqual(await got.json(), { data, updatedAt });
  });

  test('同じ同期コードで送り直すと、上書きされる', async () => {
    const code = newCode();
    await save(code, '{"n":1}');
    await save(code, '{"n":2}');

    const res = await sync(code);
    const got = (await res.json()) as { data: unknown };
    assert.deepEqual(got.data, { n: 2 });
  });

  test('まだ送っていない同期コードは 404', async () => {
    const res = await sync(newCode());
    assert.equal(res.status, 404);
  });

  test('SQL のような文字が入っていても、ただの文字として保存される（SQL インジェクション対策）', async () => {
    const code = newCode();
    const data = { memo: "'); DROP TABLE sync; --" };
    await save(code, JSON.stringify(data));

    const res = await sync(code);
    const got = (await res.json()) as { data: unknown };
    assert.deepEqual(got.data, data);
    // 表が消えていないことを確かめる
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM sync').first<number>('n');
    assert.equal(count, 1);
  });
});

describe('断る場合', () => {
  test('同期コードの形が違うと 400（短すぎる・使えない文字）', async () => {
    assert.equal((await sync('short')).status, 400);
    assert.equal((await sync('a'.repeat(42) + '!')).status, 400);
  });

  test('JSON でないデータは 400', async () => {
    const res = await put(newCode(), 'これは JSON ではない');
    assert.equal(res.status, 400);
  });

  test('オブジェクトでない JSON（配列・数・null）は 400', async () => {
    for (const body of ['[1,2]', '123', 'null']) {
      const res = await put(newCode(), body);
      assert.equal(res.status, 400, body);
    }
  });

  test('128KB を超えるデータは 413 で、保存されない', async () => {
    const code = newCode();
    const res = await put(code, JSON.stringify({ big: 'a'.repeat(128 * 1024) }));
    assert.equal(res.status, 413);
    assert.equal((await sync(code)).status, 404);
  });

  test('128KB ちょうどまでは受け付ける', async () => {
    const head = '{"big":"';
    const tail = '"}';
    const body = head + 'a'.repeat(128 * 1024 - head.length - tail.length) + tail;
    const res = await save(newCode(), body);
    assert.equal(res.status, 200);
  });

  test('localhost 以外への http のリクエストは 400、https なら通る', async () => {
    const http = await worker.fetch('http://gbf-tracker-sync.example.com/api/hello');
    assert.equal(http.status, 400);
    const https = await worker.fetch('https://gbf-tracker-sync.example.com/api/hello');
    assert.equal(https.status, 200);
  });

  // hono 4.13.15 までは、パスに改行の文字（%0A・%0D など）が入っていると、全部のパスに付けた middleware（http を断る・CORS）が
  // 飛ばされ、そのまま「メニューにない」の 404 になっていた（GHSA-h7mg-cq63-vhpq）。4.13.16 から直っている
  test('パスに改行の文字が入っていても、localhost 以外への http のリクエストは 400', async () => {
    for (const end of ['%0A', '%0D', '%E2%80%A8', '%E2%80%A9']) {
      const res = await worker.fetch(`http://gbf-tracker-sync.example.com/api/hello${end}`);
      assert.equal(res.status, 400, end);
    }
  });

  test('メニューにない場所は 404', async () => {
    const res = await worker.fetch('/api/nothing');
    assert.equal(res.status, 404);
  });
});

describe('保存する数の上限（1,000 件）', () => {
  // 1,000 件を API で送ると時間がかかるので、D1 に直接入れる
  async function fill(n: number): Promise<string[]> {
    const codes = Array.from({ length: n }, () => newCode());
    const now = new Date().toISOString();
    // 何件かずつ、1回の SQL でまとめて入れる。値は ? と bind で渡す
    // D1 は1つの SQL で渡せる値の数に上限（100 個）があるので、30 件（1件に3つで 90 個）ずつにする
    for (let i = 0; i < codes.length; i += 30) {
      const part = codes.slice(i, i + 30);
      await env.DB
        .prepare(`INSERT INTO sync (code, data, updated_at) VALUES ${part.map(() => '(?, ?, ?)').join(', ')}`)
        .bind(...part.flatMap((c) => [keyOf(c), '{}', now]))
        .run();
    }
    return codes;
  }

  test('1,000 件あると、新しい同期コードは 503 で断る', async () => {
    await fill(1000);
    const res = await save(newCode(), '{}');
    assert.equal(res.status, 503);
  });

  test('1,000 件あっても、今ある同期コードの上書きは受け付ける', async () => {
    const [code] = await fill(1000);
    const res = await save(code, '{"n":1}');
    assert.equal(res.status, 200);
  });

  test('999 件なら、新しい同期コードも受け付ける', async () => {
    await fill(999);
    const res = await save(newCode(), '{}');
    assert.equal(res.status, 200);
  });
});

describe('消す', () => {
  test('消すと 200、そのあと取ってくると 404', async () => {
    const code = newCode();
    await save(code, '{}');

    const res = await sync(code, { method: 'DELETE' });
    assert.equal(res.status, 200);
    assert.equal((await sync(code)).status, 404);
  });

  test('もともとない同期コードを消すと 404', async () => {
    const res = await sync(newCode(), { method: 'DELETE' });
    assert.equal(res.status, 404);
  });
});

describe('同期コードの送り方（Authorization ヘッダー）', () => {
  test('ヘッダーがない・Bearer の形でないと 401 で、送り方（WWW-Authenticate）を返す', async () => {
    const code = newCode();
    for (const headers of [{}, { Authorization: code }, { Authorization: `Basic ${code}` }, { Authorization: 'Bearer' }]) {
      const res = await worker.fetch('/api/sync', { headers });
      assert.equal(res.status, 401, JSON.stringify(headers));
      assert.equal(res.headers.get('WWW-Authenticate'), 'Bearer');
    }
  });

  test('Bearer は小文字でも受け付ける（大文字・小文字は区別しない決まり）', async () => {
    const code = newCode();
    await save(code, '{"n":1}');
    const res = await worker.fetch('/api/sync', { headers: { Authorization: `bearer ${code}` } });
    assert.equal(res.status, 200);
  });

  test('URL に同期コードを入れる古い形（/api/sync/<同期コード>）は、もう受け付けない（404）', async () => {
    const code = newCode();
    await save(code, '{"n":1}');
    const old = `/api/sync/${code}`;
    assert.equal((await worker.fetch(old)).status, 404);
    assert.equal((await worker.fetch(old, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"n":2}' })).status, 404);
    assert.equal((await worker.fetch(old, { method: 'DELETE' })).status, 404);
    // データは書き換わっても消えてもいない
    assert.deepEqual(((await (await sync(code)).json()) as { data: unknown }).data, { n: 1 });
  });
});

describe('CORS（呼んでよいページ）', () => {
  test('公開ページからは許可の返事が付く', async () => {
    const res = await worker.fetch('/api/hello', { headers: { Origin: 'https://syugo1142.github.io' } });
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://syugo1142.github.io');
  });

  test('ほかのページからは許可の返事が付かない', async () => {
    const res = await worker.fetch('/api/hello', { headers: { Origin: 'https://example.com' } });
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
  });

  test('同期の前の問い合わせ（プリフライト）に、PUT と Authorization・If-Match・If-None-Match ヘッダーを送ってよいと答える', async () => {
    // プリフライトには、同期コード（Authorization ヘッダー）そのものは付かない。付けて送ってよいかを聞くだけ
    const res = await worker.fetch('/api/sync', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://syugo1142.github.io',
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'Authorization, Content-Type, If-Match',
      },
    });
    assert.equal(res.status, 204);
    assert.match(res.headers.get('Access-Control-Allow-Methods') ?? '', /PUT/);
    assert.match(res.headers.get('Access-Control-Allow-Headers') ?? '', /Authorization/);
    assert.match(res.headers.get('Access-Control-Allow-Headers') ?? '', /If-Match/);
    assert.match(res.headers.get('Access-Control-Allow-Headers') ?? '', /If-None-Match/);
  });

  // ETag は、許可しないと別のオリジンの画面から読めないヘッダー
  test('画面が版（ETag）を読めるよう、ETag を見せてよいと返す', async () => {
    const code = newCode();
    await save(code, '{}');
    const res = await sync(code, { headers: { Origin: 'https://syugo1142.github.io' } });
    assert.match(res.headers.get('Access-Control-Expose-Headers') ?? '', /ETag/);
  });

  // CORS の許可が付いていない返事は、ブラウザが画面に中身を見せない。断るときにも付いていないと、画面は理由を出せない
  test('同期コードがなくて断るとき（401）にも、許可の返事が付く', async () => {
    const res = await worker.fetch('/api/sync', { headers: { Origin: 'https://syugo1142.github.io' } });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://syugo1142.github.io');
  });
});

describe('毎日の掃除（Cron Triggers）', () => {
  test('180日より前に送られたデータだけを消す', async () => {
    const now = new Date('2026-11-06T18:00:00.000Z');
    const day = 24 * 60 * 60 * 1000;
    const old = newCode();
    const recent = newCode();
    const insert = 'INSERT INTO sync (code, data, updated_at) VALUES (?, ?, ?)';
    await env.DB.prepare(insert).bind(keyOf(old), '{}', new Date(now.getTime() - 181 * day).toISOString()).run();
    await env.DB.prepare(insert).bind(keyOf(recent), '{}', new Date(now.getTime() - 179 * day).toISOString()).run();

    // 掃除を、決まった時刻に動いたことにして呼ぶ
    const result = await worker.scheduled({ cron: '0 18 * * *', scheduledTime: now });
    assert.equal(result.outcome, 'ok');

    assert.equal((await sync(old)).status, 404);
    assert.equal((await sync(recent)).status, 200);
  });
});

describe('同期コードをそのまま保存しない（ハッシュ）', () => {
  test('送ると、D1 には同期コードのハッシュが入り、同期コードそのものは入らない', async () => {
    const code = newCode();
    await save(code, '{"n":1}');
    assert.deepEqual(await storedKeys(), [keyOf(code)]);
  });

  // 【移す間だけ】のテスト。前の行（同期コードがそのまま入った行）をすべて移し終えて、サーバーの移す処理を消すときに、一緒に消す
  const insert = 'INSERT INTO sync (code, data, updated_at) VALUES (?, ?, ?)';

  test('【移す間だけ】前の行は、アクセスしたときにハッシュに書き換わり、データはそのまま取ってこられる', async () => {
    const code = newCode();
    await env.DB.prepare(insert).bind(code, '{"n":1}', '2026-12-01T00:00:00.000Z').run();

    const res = await sync(code);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { data: { n: 1 }, updatedAt: '2026-12-01T00:00:00.000Z' });
    assert.deepEqual(await storedKeys(), [keyOf(code)]);
  });

  test('【移す間だけ】前の行は、毎日の掃除でもハッシュに書き換わる', async () => {
    const codes = [newCode(), newCode()];
    for (const code of codes) await env.DB.prepare(insert).bind(code, '{}', new Date().toISOString()).run();

    const result = await worker.scheduled({ cron: '0 18 * * *', scheduledTime: new Date() });
    assert.equal(result.outcome, 'ok');
    assert.deepEqual(await storedKeys(), codes.map(keyOf).sort());
  });

  test('【移す間だけ】同じ同期コードのハッシュの行がもうあれば、掃除で前の行を消し、ハッシュの行を残す', async () => {
    const code = newCode();
    await env.DB.prepare(insert).bind(code, '{"n":1}', new Date().toISOString()).run();
    await env.DB.prepare(insert).bind(keyOf(code), '{"n":2}', new Date().toISOString()).run();

    await worker.scheduled({ cron: '0 18 * * *', scheduledTime: new Date() });
    assert.deepEqual(await storedKeys(), [keyOf(code)]);
    assert.deepEqual(((await (await sync(code)).json()) as { data: unknown }).data, { n: 2 });
  });

  test('【移す間だけ】1 回の掃除で書き換えるのは 20 行まで（残りは次の日）', async () => {
    for (let i = 0; i < 25; i++) await env.DB.prepare(insert).bind(newCode(), '{}', new Date().toISOString()).run();

    await worker.scheduled({ cron: '0 18 * * *', scheduledTime: new Date() });
    const keys = await storedKeys();
    assert.equal(keys.filter((k) => k.startsWith('sha256:')).length, 20);
    assert.equal(keys.length, 25);
  });
});

describe('競合を見つける（版の条件）', () => {
  // 返事の中身（JSON）を読む。res の型は、使う機能（json）だけを書く（テストの道具の Response の型は、Node.js のものと合わないため）
  async function body(res: { json(): Promise<unknown> }): Promise<{ updatedAt?: string; data?: unknown }> {
    return (await res.json()) as { updatedAt?: string; data?: unknown };
  }

  test('GET と PUT の返事に、版（ETag。保存した日時を " で囲んだもの）が付き、ブラウザに覚えさせない', async () => {
    const code = newCode();
    const res = await save(code, '{"n":1}');
    const { updatedAt } = await body(res);
    assert.equal(res.headers.get('ETag'), `"${updatedAt}"`);

    const got = await sync(code);
    assert.equal(got.headers.get('ETag'), `"${updatedAt}"`);
    assert.equal(got.headers.get('Cache-Control'), 'no-store');
  });

  test('If-Match が今の版なら上書きでき、版が変わる', async () => {
    const code = newCode();
    const first = (await save(code, '{"n":1}')).headers.get('ETag') ?? '';
    const res = await put(code, '{"n":2}', { 'If-Match': first });
    assert.equal(res.status, 200);
    assert.notEqual(res.headers.get('ETag'), first);
    assert.deepEqual((await body(await sync(code))).data, { n: 2 });
  });

  test('If-Match が古い版なら 412 で上書きせず、今の版を返す', async () => {
    const code = newCode();
    const old = (await save(code, '{"n":1}')).headers.get('ETag') ?? '';
    // ほかの端末が、先に送った
    const other = await save(code, '{"n":2}');
    const { updatedAt } = await body(other);

    const res = await put(code, '{"n":3}', { 'If-Match': old });
    assert.equal(res.status, 412);
    assert.equal((await body(res)).updatedAt, updatedAt);
    assert.equal(res.headers.get('ETag'), other.headers.get('ETag'));
    assert.deepEqual((await body(await sync(code))).data, { n: 2 });
  });

  test('データがないときに If-Match を付けると 412 で、版は返さない', async () => {
    const res = await put(newCode(), '{}', { 'If-Match': '"2026-12-01T00:00:00.000Z"' });
    assert.equal(res.status, 412);
    assert.equal(res.headers.get('ETag'), null);
    assert.equal((await body(res)).updatedAt, undefined);
  });

  test('If-Match の版が日時の形でなければ、どの版とも合わないので 412', async () => {
    const code = newCode();
    await save(code, '{"n":1}');
    const res = await put(code, '{"n":2}', { 'If-Match': '"abc"' });
    assert.equal(res.status, 412);
  });

  test('If-None-Match: * は、データがなければ作り、あれば 412 で上書きしない', async () => {
    const code = newCode();
    assert.equal((await put(code, '{"n":1}', { 'If-None-Match': '*' })).status, 200);
    const res = await put(code, '{"n":2}', { 'If-None-Match': '*' });
    assert.equal(res.status, 412);
    assert.ok((await body(res)).updatedAt);
    assert.deepEqual((await body(await sync(code))).data, { n: 1 });
  });

  // 版を確かめる SELECT と、書き換える UPDATE を別々に送る作りだと、両方とも保存されてしまう
  test('同じ版から同時に 2 つ送ると、片方だけが保存され、もう片方は 412', async () => {
    const code = newCode();
    const etag = (await save(code, '{"n":0}')).headers.get('ETag') ?? '';
    const results = await Promise.all([
      put(code, '{"n":1}', { 'If-Match': etag }),
      put(code, '{"n":2}', { 'If-Match': etag }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 412]);
  });

  test('上書きすると、版は必ず前より後の日時になる（同じミリ秒に続けて送っても、版が変わる）', async () => {
    const code = newCode();
    // 今より後の日時の版を入れておき、今の時刻で保存すると版が戻ってしまう状況を作る
    const future = '2099-01-01T00:00:00.000Z';
    await env.DB.prepare('INSERT INTO sync (code, data, updated_at) VALUES (?, ?, ?)').bind(keyOf(code), '{}', future).run();
    const res = await put(code, '{"n":1}', { 'If-Match': `"${future}"` });
    assert.equal(res.status, 200);
    assert.equal((await body(res)).updatedAt, '2099-01-01T00:00:00.001Z');
  });

  test('形の違う条件は 400（" で囲んでいない・* 以外の If-None-Match・両方を付ける）', async () => {
    const code = newCode();
    await save(code, '{}');
    const etag = (await sync(code)).headers.get('ETag') ?? '';
    const cases: Record<string, string>[] = [
      { 'If-Match': etag.slice(1, -1) },
      { 'If-Match': '*' },
      { 'If-None-Match': etag },
      { 'If-Match': etag, 'If-None-Match': '*' },
    ];
    for (const headers of cases) {
      assert.equal((await put(code, '{}', headers)).status, 400, JSON.stringify(headers));
    }
  });

  test('【古い画面のため】条件のない PUT も、前と同じように上書きする', async () => {
    const code = newCode();
    await save(code, '{"n":1}');
    const res = await put(code, '{"n":2}');
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('ETag'));
    assert.deepEqual((await body(await sync(code))).data, { n: 2 });
  });
});
