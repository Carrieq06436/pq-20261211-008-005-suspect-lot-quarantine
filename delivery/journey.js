import assert from 'node:assert/strict';
import {firstScreen} from './startup.js';

const info = (page, name) => page.getByRole('heading', {name, exact: true});
const button = (page, name) => page.getByRole('button', {name, exact: true});

async function form(page, fields, label) {
  for (const [name, value] of Object.entries(fields)) {
    const control = page.getByLabel(name, {exact: true});
    if (typeof value === 'string') await control.fill(value);
    else await control.selectOption(value.option);
  }
  await button(page, label).click();
}

async function waitState(page, status) {
  await page.locator('.workspace .panel-heading').getByText(new RegExp(status)).waitFor();
}

async function get(page, pathname) {
  const response = await page.request.get(pathname);
  assert.ok(response.ok(), `查询 ${pathname} 返回 ${response.status()}`);
  return response.json();
}

async function create(page) {
  await openCreate(page);
  await form(page, {样机名称: '压力测量外壳', 小组: '桥接组', 试制工艺: {option: 'milling'}, 样机件数: '2'}, '提交工单');
  await waitState(page, '待备料');
}

async function openCreate(page) {
  const summary = page.locator('.create-card summary');
  if (await page.locator('.create-card input[name="title"]').isHidden()) await summary.click();
}

async function openOrder(page, title) {
  await page.locator('.order', {hasText: title}).click();
  await page.locator('.workspace .panel-heading').getByText(title).waitFor();
}

async function plan(page, station, lot) {
  await form(page, {工位: {option: station}, 材料批: {option: lot}}, '确认备料');
}

async function finish(page, value, note) {
  await form(page, {试制结果: {option: value}, 试制说明: note}, '记录试制结果');
}

async function pauseAndResume(page) {
  await button(page, '工位管理').click();
  await info(page, '工位管理').waitFor();
  const station = page.locator('.subcard').filter({has: info(page, '精细试制台')});
  await station.getByLabel('变更原因').fill('换班检查');
  await button(page, '暂停 M-01').click();
  await button(page, '恢复 M-01').waitFor();
  await button(page, '工单办理').click();
  await waitState(page, '已备料');
  assert.equal(await button(page, '开始试制').isDisabled(), true);
  await page.getByText('工位暂停接单', {exact: true}).waitFor();
  await button(page, '工位管理').click();
  await station.getByLabel('变更原因').fill('检查完成');
  await button(page, '恢复 M-01').click();
  await button(page, '暂停 M-01').waitFor();
  await button(page, '工单办理').click();
  await waitState(page, '已备料');
}

async function reserveWithLostReceipt(page) {
  let succeeded = false;
  const pattern = '**/api/actions/plan';
  const interrupt = async route => {
    const reply = await route.fetch();
    assert.equal(reply.status(), 201);
    succeeded = true;
    await route.abort('connectionreset');
  };
  await page.route(pattern, interrupt, {times: 1});
  await plan(page, 'M-01', 'B-21');
  await page.getByRole('status').filter({hasText: /未收到确认/u}).waitFor();
  assert.equal(succeeded, true, '原备料实际已经提交');
  await page.unroute(pattern, interrupt);
  await button(page, '重试原操作').click();
  await page.getByRole('status').filter({hasText: /已找回原操作回执/u}).waitFor();
  await waitState(page, '已备料');
  const state = await get(page, '/api/stock');
  assert.equal(state.revision, 2);
  assert.equal(state.lots.find(lot => lot.id === 'B-21').reserved, 4);
}

async function downloadCsv(page, revision) {
  const download = page.waitForEvent('download');
  await page.getByRole('link', {name: '下载此版 CSV'}).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), `S-001-r${revision}.csv`);
  const stream = await file.createReadStream();
  let content = '';
  stream.setEncoding('utf8');
  for await (const chunk of stream) content += chunk;
  return content;
}

async function confirmFrozenSelection(page, csv, csvRevision) {
  const board = await get(page, '/api/board');
  const from = board.revision;
  const next = from + 1;
  const advanced = await page.request.post('/api/actions/station', {
    headers: {'x-operation-id': 'late_shift_update'},
    data: {revision: from, stationId: 'P-01', enabled: false, reason: '下班交接'},
  });
  assert.equal(advanced.status(), 201);
  await button(page, '刷新工作台').click();
  await page.getByText(`工单台版次 ${next}`, {exact: true}).waitFor();
  const switchRevision = button(page, '切换到最新版次');
  await switchRevision.waitFor();
  await page.getByText(`当前查看版次 ${from}`, {exact: true}).waitFor();
  assert.equal(await downloadCsv(page, from), csv);
  await switchRevision.click();
  await page.getByText(`当前查看版次 ${next}`, {exact: true}).waitFor();
  const newCsv = await downloadCsv(page, next);
  assert.equal(newCsv.replaceAll(`"${next}","S-001"`, `"${from}","S-001"`), csv);
  assert.equal(csvRevision, from);
}

async function quarantineLoop(page, get) {
  await button(page, '工单办理').click();
  await openCreate(page);
  await form(page, {样机名称: '封存改签外壳', 小组: '桥接组', 试制工艺: {option: 'milling'}, 样机件数: '1'}, '提交工单');
  await waitState(page, '待备料');
  await openOrder(page, '封存改签外壳');
  await plan(page, 'M-02', 'B-21');
  await waitState(page, '已备料');

  await button(page, '材料台账').click();
  await info(page, '材料台账').waitFor();
  await form(page, {材料批: {option: 'B-21'}, 封存原因: '厚度标签疑似错标'}, '发起封存');
  await page.getByRole('heading', {name: '板材 B-21 · 封存中'}).waitFor();
  const sealedStock = await get(page, '/api/stock');
  const sealedLot = sealedStock.lots.find(lot => lot.id === 'B-21');
  assert.equal(sealedLot.status, 'sealed');
  assert.equal(sealedLot.frozen, 12);
  assert.equal(sealedLot.available, 0);

  await button(page, '工单办理').click();
  await page.getByText('封存', {exact: true}).first().waitFor();
  await page.getByText(/材料批 B-21 已封存/u).waitFor();
  assert.equal(await button(page, '开始试制').isDisabled(), true);
  await page.getByLabel('改签到材料批', {exact: true}).selectOption('B-22');
  await button(page, '改签材料批').click();
  await page.getByRole('status').filter({hasText: /办理成功/u}).waitFor();
  await waitState(page, '已备料');
  const moved = await get(page, '/api/orders/S-002');
  assert.equal(moved.attempt.material.lotId, 'B-22');
  assert.equal((await get(page, '/api/stock')).lots.find(lot => lot.id === 'B-21').frozen, 14);

  await button(page, '材料台账').click();
  await info(page, '材料台账').waitFor();
  const sealedCard = page.locator('.hold-card', {hasText: '板材 B-21'});
  await sealedCard.getByLabel('核验说明').fill('复检厚度合格');
  await sealedCard.getByRole('button', {name: '核验解封'}).click();
  await page.getByRole('status').filter({hasText: /办理成功/u}).waitFor();
  await page.getByText('发起封存', {exact: true}).waitFor();
  const released = (await get(page, '/api/stock')).lots.find(lot => lot.id === 'B-21');
  assert.equal(released.status, 'active');
  assert.equal(released.available, 14);

  await button(page, '工单办理').click();
  await waitState(page, '已备料');
  await openCreate(page);
  await form(page, {样机名称: '阻燃支架', 小组: '桥接组', 试制工艺: {option: 'printing'}, 样机件数: '1'}, '提交工单');
  await waitState(page, '待备料');
  await openOrder(page, '阻燃支架');
  await plan(page, 'P-01', 'F-08');
  await waitState(page, '已备料');
  await form(page, {操作员: '台班三'}, '开始试制');
  await waitState(page, '试制中');
  await finish(page, 'made', '成型完成待终检');
  await waitState(page, '待终检');
  await form(page, {检验员: '核验二', 孔距: {option: 'yes'}, 承托: {option: 'yes'}}, '提交终检');
  await waitState(page, '待交接');

  await button(page, '材料台账').click();
  await info(page, '材料台账').waitFor();
  await form(page, {材料批: {option: 'F-08'}, 封存原因: '阻燃等级标签存疑'}, '发起封存');
  await button(page, '交接清单').click();
  await info(page, '样机交接').waitFor();
  await page.getByText(/材料批 F-08 封存中/u).waitFor();
  assert.equal(await page.getByRole('button', {name: '确认样机交接'}).count(), 0);

  await button(page, '材料台账').click();
  await info(page, '材料台账').waitFor();
  const f08Card = page.locator('.hold-card', {hasText: '成型材 F-08'});
  await f08Card.getByLabel('判废说明').fill('确认阻燃等级错标');
  await f08Card.getByRole('button', {name: '判废停用'}).click();
  await page.getByRole('row', {name: /成型材 F-08[\s\S]*判废停用/u}).waitFor();
  const scrapped = (await get(page, '/api/stock')).lots.find(lot => lot.id === 'F-08');
  assert.equal(scrapped.status, 'scrapped');
  assert.equal(scrapped.available, 0);
  assert.ok(scrapped.scrapped.remaining > 0);

  await button(page, '交接清单').click();
  await info(page, '样机交接').waitFor();
  const handoffList = await get(page, '/api/transfers');
  assert.equal(handoffList.items.some(item => item.id === 'S-003'), false,
    '判废失效的试次必须退出交接清单');
  await button(page, '工单办理').click();
  await openOrder(page, '阻燃支架');
  await page.getByText(/材料批 F-08 已判废停用/u).waitFor();
  const scrappedOrder = await get(page, '/api/orders/S-003');
  assert.equal(scrappedOrder.phase, 'failed');
  assert.equal(scrappedOrder.attempt.status, 'invalid');
  const traceReport = await get(page, '/api/orders/S-003/trace');
  assert.equal(traceReport.attempts[0].inspection.passed, true);
  assert.ok(traceReport.events.some(event => event.kind === 'lot_scrapped'));
}

export async function journey(page, host, capture) {
  await firstScreen(page, host, capture);
  await create(page);
  await reserveWithLostReceipt(page);
  await capture('workorder_opened');
  await pauseAndResume(page);
  await form(page, {操作员: '台班一'}, '开始试制');
  await waitState(page, '试制中');
  await finish(page, 'failed', '夹具定位不稳');
  await waitState(page, '待复做');
  await capture('common_work_completed');

  await button(page, '查看该单追溯').click();
  await info(page, '压力测量外壳 · 追溯').waitFor();
  const early = await downloadCsv(page, 6);
  assert.match(early, /"B-21","4","consumed","正常","failed"/u);
  await capture('first_trace');

  await button(page, '工单办理').click();
  await waitState(page, '待复做');
  await plan(page, 'M-02', 'B-22');
  await waitState(page, '已备料');
  await form(page, {操作员: '台班二'}, '开始试制');
  await waitState(page, '试制中');
  await finish(page, 'made', '样机已提交终检');
  await waitState(page, '待终检');
  await form(page, {检验员: '核验一', 尺寸: {option: 'yes'}, 边缘: {option: 'yes'}}, '提交终检');
  await waitState(page, '待交接');

  await button(page, '办理样机交接').click();
  await info(page, '样机交接').waitFor();
  await capture('first_handoff');
  const preHandoff = await get(page, '/api/orders/S-001/trace');
  assert.equal(preHandoff.order.phase, 'accepted');
  await form(page, {接收人: '保管员', 接收地点: '样机柜', 签收编号: 'G-16'}, '确认样机交接');
  await page.getByText('G-16', {exact: true}).waitFor();

  await button(page, '材料台账').click();
  await info(page, '材料台账').waitFor();
  await page.getByRole('row', {name: /板材 B-21/u}).waitFor();
  await capture('first_materials');
  const {lots} = await get(page, '/api/stock');
  assert.deepEqual(lots.slice(0, 2).map(lot => [lot.id, lot.consumed, lot.reserved, lot.available]),
    [['B-21', 4, 0, 14], ['B-22', 4, 0, 4]]);
  await button(page, '工单办理').click();
  await waitState(page, '已交接');
  await button(page, '查看该单追溯').click();
  await info(page, '压力测量外壳 · 追溯').waitFor();
  const final = await downloadCsv(page, 11);
  assert.match(final, /"B-22","4","consumed","正常","delivered","核验一","G-16"/u);
  const prior = await get(page, '/api/orders/S-001/trace?revision=6');
  const report = await get(page, '/api/orders/S-001/trace');
  assert.equal(prior.order.phase, 'failed');
  assert.equal(prior.attempts.length, 1);
  assert.equal(report.order.phase, 'delivered');
  assert.equal(report.attempts.length, 2);
  assert.equal(report.consumption, 8);
  await quarantineLoop(page, get);
  await capture('quarantine_completed');
  await button(page, '工单办理').click();
  await openOrder(page, '压力测量外壳');
  await button(page, '查看该单追溯').click();
  await info(page, '压力测量外壳 · 追溯').waitFor();
  const latestTrace = await get(page, '/api/orders/S-001/trace');
  const latestCsv = await downloadCsv(page, latestTrace.revision);
  assert.match(latestCsv, /"B-22","4","consumed","正常","delivered","核验一","G-16"/u);
  await confirmFrozenSelection(page, latestCsv, latestTrace.revision);
  await capture('final_trace');
  const quarantineStock = await get(page, '/api/stock');
  return {early, final, prior, report, lots, quarantine: quarantineStock};
}
