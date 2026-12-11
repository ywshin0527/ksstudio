'use strict';
// 서버 규칙 자동 점검: STORE=memory 로 서버를 띄우고 실제 요청을 보내 봐요.  실행: node test.js
process.env.STORE = 'memory'; process.env.PORT = '0'; process.env.ADMIN_ID = 'boss'; process.env.ADMIN_PASSWORD = 'adminpw1';
process.env.TOKEN_SECRET = 'test-secret'; process.env.KART_COOLDOWN_MS = '0';
const assert = require('assert');
const { boot, server } = require('./server');
let base, pass = 0;
async function call(method, path, body, tok) {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, j: await r.json() };
}
const t = async (name, fn) => { await fn(); pass++; console.log('ok  ' + name); };
const LOGO = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
(async () => {
  await boot(); base = 'http://127.0.0.1:' + server.address().port;
  let admin, a, b;
  await t('어드민 계정은 가입할 수 없고, 비밀번호로만 로그인', async () => {
    assert.strictEqual((await call('POST', '/api/signup', { id: 'boss', pw: 'x1234' })).s, 403);
    const r = await call('POST', '/api/login', { id: 'boss', pw: 'adminpw1' }); assert.strictEqual(r.s, 200); admin = r.j.token;
    assert.strictEqual((await call('POST', '/api/login', { id: 'boss', pw: 'nope' })).s, 401);
  });
  await t('가입 시 코인 100, 중복 아이디 막기', async () => {
    a = (await call('POST', '/api/signup', { id: 'alice', pw: 'pw1234' })).j.token; b = (await call('POST', '/api/signup', { id: 'bob', pw: 'pw1234' })).j.token;
    assert.strictEqual((await call('POST', '/api/signup', { id: 'alice', pw: 'pw1234' })).s, 409);
    const d = (await call('GET', '/api/data', null, a)).j.data; assert.strictEqual(d.wallets.length, 1); assert.strictEqual(d.wallets[0].coins, 100);
    assert.strictEqual(d.accounts.length, 0); assert.ok(!JSON.stringify(d).includes('hash'));
  });
  await t('잘못된 토큰은 로그인 취급 안 함', async () => { assert.strictEqual((await call('POST', '/api/doc', { col: 'posts', data: { title: 'x' } }, a + 'x')).s, 401); });
  let gid;
  await t('게임 올리기: 허용 호스트만, 공식 체크는 어드민만', async () => {
    const g = { name: 'G', url: 'https://evil.example.com/x', logo: LOGO, price: 50, official: true };
    assert.strictEqual((await call('POST', '/api/doc', { col: 'games', data: g }, a)).s, 400);
    g.url = 'https://alice.github.io/g/'; assert.strictEqual((await call('POST', '/api/doc', { col: 'games', id: 'g1', data: g }, a)).s, 200);
    gid = 'g1'; const got = (await call('GET', '/api/data', null, a)).j.data.games.find((x) => x.id === gid);
    assert.strictEqual(got.official, false); assert.strictEqual(got.owner, 'alice'); assert.strictEqual(got.price, 50);
  });
  await t('유료 게임 주소는 낸 사람에게만 보임, 구매하면 코인이 올린 사람에게', async () => {
    const seen = (tok) => call('GET', '/api/data', null, tok).then((r) => r.j.data.games.find((x) => x.id === gid));
    assert.ok((await seen(a)).url); assert.ok(!(await seen(b)).url);
    assert.strictEqual((await call('POST', '/api/buy', { g: gid }, b)).s, 200);
    assert.ok((await seen(b)).url);
    assert.strictEqual((await call('GET', '/api/data', null, b)).j.data.wallets[0].coins, 50);
    assert.strictEqual((await call('GET', '/api/data', null, a)).j.data.wallets[0].coins, 150);
    assert.strictEqual((await call('POST', '/api/buy', { g: gid }, b)).s, 200); // 두 번 눌러도 두 번 내지 않아요
    assert.strictEqual((await call('GET', '/api/data', null, b)).j.data.wallets[0].coins, 50);
  });
  await t('남의 게임은 못 지우고, 주인과 어드민은 지울 수 있음', async () => {
    assert.strictEqual((await call('DELETE', '/api/doc/games/' + gid, null, b)).s, 403);
    assert.strictEqual((await call('DELETE', '/api/doc/games/' + gid, null, a)).s, 200);
  });
  await t('좋아요는 내 이름으로만', async () => {
    await call('POST', '/api/doc', { col: 'games', id: 'g2', data: { name: 'H', url: 'https://x.itch.io/h', logo: LOGO } }, a);
    await call('POST', '/api/doc', { col: 'likes', data: { g: 'g2', u: 'alice' } }, b);
    const l = (await call('GET', '/api/data', null, b)).j.data.likes; assert.deepStrictEqual(l.map((x) => x.id), ['g2__bob']);
  });
  await t('이벤트 코인은 한 번만, 끝난 이벤트는 못 받음', async () => {
    assert.strictEqual((await call('POST', '/api/claim-drop', { id: 'launch500' }, b)).s, 200);
    assert.strictEqual((await call('POST', '/api/claim-drop', { id: 'launch500' }, b)).s, 409);
    assert.strictEqual((await call('POST', '/api/doc', { col: 'drops', data: { coins: 5, title: 'x' } }, b)).s, 403);
    assert.strictEqual((await call('POST', '/api/doc', { col: 'drops', id: 'd1', data: { coins: 20, title: '이벤트', end: Date.now() + 1e6 } }, admin)).s, 200);
    assert.strictEqual((await call('POST', '/api/claim-drop', { id: 'd1' }, b)).s, 200);
  });
  await t('채굴장은 하루 한 번, 연속 보너스는 첫날 0', async () => {
    assert.strictEqual((await call('POST', '/api/doc', { col: 'mines', id: 'm1', data: { name: '채굴', url: 'https://x.itch.io/m', coins: 10 } }, admin)).s, 200);
    const r = await call('POST', '/api/claim-mine', { id: 'm1' }, a); assert.strictEqual(r.s, 200); assert.strictEqual(r.j.bonus, 0);
    assert.strictEqual((await call('POST', '/api/claim-mine', { id: 'm1' }, a)).s, 409);
  });
  await t('카트 보상은 1~10, 하루 20번까지', async () => {
    assert.strictEqual((await call('POST', '/api/reward', { n: 999 }, a)).s, 400);
    let last; for (let i = 0; i < 21; i++) last = await call('POST', '/api/reward', { n: 10 }, b);
    assert.strictEqual(last.s, 429);
  });
  await t('일반 유저는 어드민 기능을 못 씀', async () => {
    for (const p of ['/api/admin/give', '/api/admin/gift-all', '/api/admin/reset-password', '/api/admin/official', '/api/admin/import'])
      assert.strictEqual((await call('POST', p, { id: 'alice', coins: 999 }, a)).s, 403, p);
    assert.strictEqual((await call('GET', '/api/admin/export', null, a)).s, 403);
  });
  await t('어드민: 코인 지급, 전체 지급, 비번 초기화(기존 토큰 무효)', async () => {
    const before = (await call('GET', '/api/data', null, b)).j.data.wallets[0].coins;
    await call('POST', '/api/admin/give', { id: 'bob', coins: 100 }, admin);
    await call('POST', '/api/admin/gift-all', { coins: 7, title: '선물' }, admin);
    assert.strictEqual((await call('GET', '/api/data', null, b)).j.data.wallets[0].coins, before + 107);
    await call('POST', '/api/admin/reset-password', { id: 'bob', pw: 'newpw1' }, admin);
    assert.strictEqual((await call('GET', '/api/data', null, b)).j.data.me.uid, '');
    assert.strictEqual((await call('POST', '/api/login', { id: 'bob', pw: 'newpw1' })).s, 200);
  });
  await t('마스코트: 정해진 8마리만, 친밀도는 서버가 한 번에 최대 3씩, 로그인 필요', async () => {
    assert.strictEqual((await call('POST', '/api/mascot', { id: 'dragon' }, a)).s, 400);
    assert.strictEqual((await call('POST', '/api/mascot', { id: 'bulbul' })).s, 401);
    assert.strictEqual((await call('POST', '/api/mascot', { id: 'hexa' }, a)).s, 200);
    assert.strictEqual((await call('POST', '/api/mascot-love', { n: 999 }, a)).j.love, 3);
    assert.strictEqual((await call('POST', '/api/mascot-love', { n: 1 }, a)).j.love, 4);
    const w = (await call('GET', '/api/data', null, a)).j.data.wallets[0]; assert.strictEqual(w.mascot, 'hexa'); assert.strictEqual(w.mlove, 4);
  });
  await t('수다방 채팅: 로그인해야 보내고, 길이·도배 제한, 내 메시지만 지움', async () => {
    const carol = (await call('POST', '/api/signup', { id: 'carol', pw: 'pw1234' })).j.token;
    assert.strictEqual((await call('POST', '/api/chat', { text: 'hi' })).s, 401);
    assert.strictEqual((await call('POST', '/api/chat', { text: '   ' }, a)).s, 400);
    const r1 = await call('POST', '/api/chat', { text: '안녕!' + 'ㅋ'.repeat(300) }, a); assert.strictEqual(r1.s, 200); assert.ok(r1.j.msg.text.length <= 200);
    const first = r1.j.msg;
    const lst = await call('GET', '/api/chat?after=0'); assert.ok(lst.j.msgs.some((m) => m.id === first.id));
    assert.strictEqual((await call('GET', '/api/chat?after=' + first.s)).j.msgs.length, 0);
    assert.strictEqual((await call('POST', '/api/chat/delete', { id: first.id }, admin)).s, 200); // 어드민은 지울 수 있어요
    const r2 = await call('POST', '/api/chat', { text: '둘째' }, a);
    assert.strictEqual((await call('POST', '/api/chat/delete', { id: r2.j.msg.id }, carol)).s, 403);
    assert.strictEqual((await call('POST', '/api/chat/delete', { id: r2.j.msg.id }, a)).s, 200);
    let hit = 0; for (let i = 0; i < 10; i++) if ((await call('POST', '/api/chat', { text: 'x' + i }, a)).s === 429) hit++; assert.ok(hit > 0);
  });
  await t('마스코트 키우기: 먹이 값, 배부름, 호감도, 선물', async () => {
    const dan = (await call('POST', '/api/signup', { id: 'dan', pw: 'pw1234' })).j.token;
    assert.strictEqual((await call('POST', '/api/mascot-feed', { food: 'candy' })).s, 401);
    assert.strictEqual((await call('POST', '/api/mascot-feed', { food: 'candy' }, dan)).s, 400); // 마스코트 없음
    await call('POST', '/api/mascot', { id: 'bulbul' }, dan);
    assert.strictEqual((await call('POST', '/api/mascot-feed', { food: 'pizza' }, dan)).s, 400);
    const r1 = await call('POST', '/api/mascot-feed', { food: 'candy' }, dan); assert.strictEqual(r1.s, 200);
    assert.strictEqual(r1.j.coins, 100 - 5 + r1.j.gift); assert.strictEqual(r1.j.bond, 2); assert.strictEqual(r1.j.full, 30);
    const r2 = await call('POST', '/api/mascot-feed', { food: 'cookie' }, dan); assert.strictEqual(r2.s, 200); assert.strictEqual(r2.j.full, 85);
    assert.strictEqual((await call('POST', '/api/mascot-feed', { food: 'candy' }, dan)).s, 400); // 배불러요
  });
  await t('아이템 상점: 값, 보관, 코드 만들기, 한 번만 쓰는 코드', async () => {
    const eve = (await call('POST', '/api/signup', { id: 'eve', pw: 'pw1234' })).j.token;
    await call('POST', '/api/admin/give', { id: 'eve', coins: 500 }, admin); // 100 + 500 = 600
    assert.strictEqual((await call('POST', '/api/shop-buy', { item: 'skincase' })).s, 401);
    assert.strictEqual((await call('POST', '/api/shop-buy', { item: 'nope' }, eve)).s, 400);
    assert.strictEqual((await call('POST', '/api/shop-buy', { item: 'ticket', qty: 99 }, eve)).s, 400);
    const r = await call('POST', '/api/shop-buy', { item: 'skincase', qty: 2 }, eve); assert.strictEqual(r.s, 200); assert.strictEqual(r.j.coins, 200); assert.strictEqual(r.j.count, 2);
    const r2 = await call('POST', '/api/shop-buy', { item: 'ticket_ltd', qty: 2 }, eve); assert.strictEqual(r2.j.coins, 0);
    assert.strictEqual((await call('POST', '/api/shop-buy', { item: 'ticket' }, eve)).s, 400); // 스타더스트 부족
    assert.strictEqual((await call('POST', '/api/item-code', { item: 'ticket' }, eve)).s, 400); // 가진 게 없어요
    const c = await call('POST', '/api/item-code', { item: 'skincase' }, eve); assert.strictEqual(c.s, 200); assert.ok(/^KS-[0-9A-F]{10}$/.test(c.j.code));
    assert.strictEqual((await call('POST', '/api/voucher/redeem', { code: c.j.code, game: 'CATWAR' })).s, 400); // 다른 게임이면 거절, 코드는 그대로
    const rd = await call('POST', '/api/voucher/redeem', { code: c.j.code.toLowerCase(), game: 'shotter' }); assert.strictEqual(rd.s, 200); assert.strictEqual(rd.j.game, 'SHOTTER'); assert.strictEqual(rd.j.user, 'eve');
    assert.strictEqual((await call('POST', '/api/voucher/redeem', { code: c.j.code })).s, 409);
    assert.strictEqual((await call('POST', '/api/voucher/redeem', { code: 'KS-NOPE' })).s, 404);
    const snap = await call('GET', '/api/data', null, eve); assert.strictEqual(snap.j.data.wallets.find((w) => w.id === 'eve').items.skincase, 1);
  });
  await t('비밀번호 바꾸기, 계정 삭제', async () => {
    const r = await call('POST', '/api/change-password', { old: 'pw1234', pw: 'second1' }, a); assert.strictEqual(r.s, 200); a = r.j.token;
    assert.strictEqual((await call('POST', '/api/change-password', { old: 'pw1234', pw: 'third33' }, a)).s, 403);
    assert.strictEqual((await call('POST', '/api/delete-account', { pw: 'wrong' }, a)).s, 403);
    assert.strictEqual((await call('POST', '/api/delete-account', { pw: 'second1' }, a)).s, 200);
    assert.strictEqual((await call('POST', '/api/login', { id: 'alice', pw: 'second1' })).s, 401);
    assert.ok(!(await call('GET', '/api/data', null, admin)).j.data.games.some((g) => g.owner === 'alice')); // 올린 게임도 같이 지워짐
  });
  await t('내보내기/불러오기, 변경 없으면 same 응답', async () => {
    const ex = await call('GET', '/api/admin/export', null, admin); assert.ok(ex.j.docs.length > 3);
    assert.strictEqual((await call('POST', '/api/admin/import', { docs: ex.j.docs }, admin)).j.count, ex.j.docs.length);
    const d = await call('GET', '/api/data', null, admin); assert.strictEqual((await call('GET', '/api/data?v=' + encodeURIComponent(d.j.v), null, admin)).j.same, true);
  });
  console.log('\n' + pass + '개 통과'); server.close(); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
