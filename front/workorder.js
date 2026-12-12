import {button, facts, field, form, input, node, select, title} from './dom.js';

function plan(detail, send) {
  const stations = detail.stationOptions.map(item => ({
    ...item,
    title: `${item.title} · ${item.ok ? item.active ? '可排程，当前忙' : item.id : item.reason}`,
  }));
  const lots = detail.lotOptions.map(item => ({
    ...item, name: `${item.name} · 可用 ${item.available} / 所需 ${item.quantity}${item.ok ? '' : ' · ' + item.reason}`,
  }));
  return form('确认备料', values => send('plan', values), [
    field('工位', select('stationId', stations)),
    field('材料批', select('lotId', lots)),
  ], !stations.some(item => item.ok) || !lots.some(item => item.ok));
}

function relotPanel(detail, send) {
  const lots = detail.relotOptions.map(item => ({
    ...item, name: `${item.name} · 可用 ${item.available} / 所需 ${item.quantity}${item.ok ? '' : ' · ' + item.reason}`,
  }));
  return node('div', {class: 'hold-panel'},
    node('p', {class: 'warning'},
      `材料批 ${detail.lot.id} 已封存：${detail.lot.reason}，不能开工。可改签其他材料批继续办理，或撤单退出。`),
    form('改签材料批', values => send('relot', values), [
      field('改签到材料批', select('lotId', lots)),
    ], !lots.some(item => item.ok)));
}

function start(detail, send) {
  return node('div', {},
    !detail.start.ok && node('p', {class: 'warning'}, detail.start.reason),
    form('开始试制', values => send('start', values), [
      field('操作员', input('operator', {maxlength: 40})),
    ], !detail.start.ok));
}

function conclude(send) {
  return form('记录试制结果', values => send('conclude', values), [
    field('试制结果', select('outcome', [
      {id: 'made', name: '完工待终检'},
      {id: 'failed', name: '试制失败'},
    ])),
    field('试制说明', input('note', {maxlength: 200, required: false})),
  ]);
}

function inspect(detail, send) {
  return form('提交终检', ({inspector, note, ...values}) => send('inspect', {
    inspector,
    note,
    criteria: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value === 'yes'])),
  }), [
    field('检验员', input('inspector', {maxlength: 40})),
    ...detail.checks.map(check => field(check, select(check, [
      {id: 'yes', name: '合格'}, {id: 'no', name: '不合格'},
    ]))),
    field('检验说明', input('note', {maxlength: 200, required: false})),
  ]);
}

export function workOrder(detail, send, openTrace, openTransfers) {
  const {id, title: name, status, actions, attempt, lot} = detail;
  const submit = (action, values) => send(action, {orderId: id, ...values});
  const lotBlocked = lot && lot.status !== 'active';
  const lotBanner = lotBlocked && node('p', {
    class: lot.status === 'scrapped' ? 'scrap-banner' : 'hold-banner',
    role: 'alert',
  }, lot.status === 'scrapped'
    ? `材料批 ${lot.id} 已判废停用，该工单需重新备料复做。`
    : `材料批 ${lot.id} 封存中：${lot.reason}（封存于 ${lot.sealedAt}）`);
  const phasePanel = [
    actions.includes('relot') && relotPanel(detail, submit),
    actions.includes('plan') && plan(detail, submit),
    actions.includes('start') && start(detail, submit),
    actions.includes('conclude') && conclude(submit),
    actions.includes('inspect') && inspect(detail, submit),
    actions.includes('handoff') && (detail.handoff
      ? node('div', {}, node('p', {class: 'warning', role: 'alert'}, detail.handoff.reason),
        button('查看交接清单', openTransfers, {disabled: true}))
      : button('办理样机交接', openTransfers, {class: 'primary'})),
  ];
  const recent = attempt && facts([
    ['最近试次', attempt.id],
    ['工位', attempt.stationId],
    ['材料批', attempt.material.lotId + (lot ? ` · ${lot.statusText}` : '')],
    ['用料量', attempt.material.quantity],
    ['试制说明', attempt.outcome?.note],
    ['检验说明', attempt.inspection?.note],
  ]);
  const cancellation = actions.includes('cancel') && node('details', {},
    node('summary', {}, '撤单办理'),
    form('确认撤单', values => submit('cancel', values), [
      field('撤单原因', input('reason', {maxlength: 120})),
    ]));
  return node('article', {class: 'card'},
    title(name, `${id} · ${status}`), lotBanner, facts([
      ['小组', detail.team], ['工艺', detail.method], ['件数', detail.pieces],
    ]),
    recent, phasePanel, cancellation, button('查看该单追溯', () => openTrace(id)));
}
