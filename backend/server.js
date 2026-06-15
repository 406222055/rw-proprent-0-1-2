import http from 'node:http';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const frontendRoot = path.join(projectRoot, 'frontend');
const dataFile = path.join(__dirname, 'data.json');
const port = Number(process.env.PORT || 4321);

const damageRatios = {
  none: 0,
  minor: 0.1,
  moderate: 0.35,
  severe: 0.7,
  lost: 1
};

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg'
};

async function readStore() {
  const text = await readFile(dataFile, 'utf8');
  return JSON.parse(text);
}

async function writeStore(store) {
  await writeFile(dataFile, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function badRequest(message, details = {}) {
  const error = new Error(message);
  error.statusCode = 400;
  error.details = details;
  return error;
}

function notFound(message) {
  const error = new Error(message);
  error.statusCode = 404;
  return error;
}

function makeId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function toNumber(value, fieldName) {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue) || numberValue < 0) {
    throw badRequest(`${fieldName} 必须是非负数字`);
  }
  return Math.round(numberValue);
}

function daysBetween(startDate, endDate) {
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    throw badRequest('租期日期不正确');
  }
  return Math.max(1, Math.floor((end - start) / 86400000) + 1);
}

function requireText(payload, fieldName) {
  const value = String(payload[fieldName] || '').trim();
  if (!value) {
    throw badRequest(`${fieldName} 不能为空`);
  }
  return value;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString('utf8');
  if (!body) {
    return {};
  }
  try {
    return JSON.parse(body);
  } catch {
    throw badRequest('请求体必须是 JSON');
  }
}

function enrichRental(rental, props) {
  return {
    ...rental,
    items: rental.items.map((item) => ({
      ...item,
      prop: props.find((prop) => prop.id === item.propId) || null
    }))
  };
}

function getSummary(store) {
  const activeRentals = store.rentals.filter((rental) => rental.status === 'rented');
  const returnedRentals = store.rentals.filter((rental) => rental.status === 'returned');
  const pendingCompensations = store.rentals
    .filter((rental) => rental.status === 'returned' && rental.compensationTotal > rental.paidTotal)
    .reduce((sum, rental) => sum + rental.compensationTotal - rental.paidTotal, 0);
  const pendingReservations = store.reservations.filter((r) => r.status === 'pending');
  const approvedReservations = store.reservations.filter((r) => r.status === 'approved');

  return {
    propCount: store.props.length,
    availableUnits: store.props.reduce((sum, prop) => sum + prop.stockAvailable, 0),
    activeRentalCount: activeRentals.length,
    returnedRentalCount: returnedRentals.length,
    rentReceivable: store.rentals.reduce((sum, rental) => sum + rental.rentTotal, 0),
    depositHeld: activeRentals.reduce((sum, rental) => sum + rental.depositTotal, 0),
    compensationReceivable: pendingCompensations,
    pendingReservationCount: pendingReservations.length,
    approvedReservationCount: approvedReservations.length,
    notificationCount: store.notifications.filter((n) => !n.read).length
  };
}

function datesOverlap(start1, end1, start2, end2) {
  const s1 = new Date(`${start1}T00:00:00`).getTime();
  const e1 = new Date(`${end1}T00:00:00`).getTime();
  const s2 = new Date(`${start2}T00:00:00`).getTime();
  const e2 = new Date(`${end2}T00:00:00`).getTime();
  return s1 <= e2 && s2 <= e1;
}

function getReservedQuantity(store, propId, startDate, endDate, excludeReservationId = null) {
  let reserved = 0;
  const conflictSources = [];

  for (const rental of store.rentals) {
    if (rental.status !== 'rented') continue;
    if (!datesOverlap(startDate, endDate, rental.startDate, rental.endDate)) continue;
    const item = rental.items.find((i) => i.propId === propId);
    if (item) {
      reserved += item.quantity;
      conflictSources.push({
        type: 'rental',
        id: rental.id,
        orderNo: rental.orderNo,
        crewName: rental.crewName,
        startDate: rental.startDate,
        endDate: rental.endDate,
        quantity: item.quantity
      });
    }
  }

  for (const reservation of store.reservations) {
    if (reservation.status !== 'approved') continue;
    if (excludeReservationId && reservation.id === excludeReservationId) continue;
    if (!datesOverlap(startDate, endDate, reservation.startDate, reservation.endDate)) continue;
    const item = reservation.items.find((i) => i.propId === propId);
    if (item) {
      reserved += item.quantity;
      conflictSources.push({
        type: 'reservation',
        id: reservation.id,
        reservationNo: reservation.reservationNo,
        crewName: reservation.crewName,
        startDate: reservation.startDate,
        endDate: reservation.endDate,
        quantity: item.quantity
      });
    }
  }

  return { reserved, conflictSources };
}

function checkAvailability(store, propId, startDate, endDate, excludeReservationId = null) {
  const prop = store.props.find((p) => p.id === propId);
  if (!prop) return { available: 0, reserved: 0, conflictSources: [] };
  const { reserved, conflictSources } = getReservedQuantity(store, propId, startDate, endDate, excludeReservationId);
  return {
    available: Math.max(0, prop.stockTotal - reserved),
    reserved,
    total: prop.stockTotal,
    conflictSources
  };
}

function enrichReservation(reservation, props) {
  return {
    ...reservation,
    items: reservation.items.map((item) => ({
      ...item,
      prop: props.find((prop) => prop.id === item.propId) || null
    }))
  };
}

function createReservation(store, payload) {
  const days = daysBetween(payload.startDate, payload.endDate);
  const requestItems = Array.isArray(payload.items) ? payload.items : [];
  if (!requestItems.length) {
    throw badRequest('至少选择一个道具');
  }

  const reservation = {
    id: makeId('resv'),
    reservationNo: `RS${new Date().toISOString().slice(0, 10).replaceAll('-', '')}${String(store.reservations.length + 1).padStart(3, '0')}`,
    crewName: requireText(payload, 'crewName'),
    contactName: requireText(payload, 'contactName'),
    contactPhone: requireText(payload, 'contactPhone'),
    sceneName: requireText(payload, 'sceneName'),
    startDate: requireText(payload, 'startDate'),
    endDate: requireText(payload, 'endDate'),
    status: 'pending',
    rentTotal: 0,
    depositTotal: 0,
    note: String(payload.note || '').trim(),
    createdAt: new Date().toISOString(),
    reviewedAt: null,
    reviewNote: '',
    convertedRentalId: null,
    items: []
  };

  const allConflicts = {};
  let hasConflict = false;

  for (const requestItem of requestItems) {
    const prop = store.props.find((item) => item.id === requestItem.propId);
    if (!prop) {
      throw notFound('道具不存在');
    }
    const quantity = toNumber(requestItem.quantity, 'quantity');
    if (quantity <= 0) {
      throw badRequest('预约数量必须大于 0');
    }

    const availability = checkAvailability(store, prop.id, reservation.startDate, reservation.endDate);
    if (availability.available < quantity) {
      hasConflict = true;
      allConflicts[prop.id] = {
        propId: prop.id,
        propName: prop.name,
        requested: quantity,
        available: availability.available,
        reserved: availability.reserved,
        total: availability.total,
        conflictSources: availability.conflictSources
      };
    }

    const rentAmount = prop.dailyRate * quantity * days;
    const depositAmount = prop.deposit * quantity;

    reservation.rentTotal += rentAmount;
    reservation.depositTotal += depositAmount;
    reservation.items.push({
      id: makeId('item'),
      propId: prop.id,
      propName: prop.name,
      quantity,
      dailyRate: prop.dailyRate,
      deposit: prop.deposit,
      days,
      rentAmount,
      depositAmount
    });
  }

  if (hasConflict) {
    const error = badRequest('档期冲突，无法提交预约');
    error.details = { conflicts: Object.values(allConflicts) };
    throw error;
  }

  store.reservations.unshift(reservation);
  return reservation;
}

function approveReservation(store, reservationId, payload = {}) {
  const reservation = store.reservations.find((r) => r.id === reservationId);
  if (!reservation) {
    throw notFound('预约单不存在');
  }
  if (reservation.status !== 'pending') {
    throw badRequest('只有待审核的预约可以审核');
  }

  const allConflicts = {};
  let hasConflict = false;

  for (const item of reservation.items) {
    const availability = checkAvailability(store, item.propId, reservation.startDate, reservation.endDate, reservation.id);
    if (availability.available < item.quantity) {
      hasConflict = true;
      allConflicts[item.propId] = {
        propId: item.propId,
        propName: item.propName,
        requested: item.quantity,
        available: availability.available,
        reserved: availability.reserved,
        total: availability.total,
        conflictSources: availability.conflictSources
      };
    }
  }

  if (hasConflict) {
    const error = badRequest('审核失败：档期发生冲突');
    error.details = { conflicts: Object.values(allConflicts) };
    throw error;
  }

  const stockShortages = [];
  for (const item of reservation.items) {
    const prop = store.props.find((p) => p.id === item.propId);
    if (prop && prop.stockAvailable < item.quantity) {
      stockShortages.push({
        propId: item.propId,
        propName: item.propName,
        requested: item.quantity,
        stockAvailable: prop.stockAvailable,
        stockTotal: prop.stockTotal,
        reason: `${prop.name} 当前可租库存不足，需要 ${item.quantity} 件，实际可租 ${prop.stockAvailable} 件`
      });
    }
  }

  if (stockShortages.length) {
    const error = badRequest('审核失败：当前可租库存不足');
    error.details = { shortages: stockShortages };
    throw error;
  }

  const rental = {
    id: makeId('rental'),
    orderNo: `RO${new Date().toISOString().slice(0, 10).replaceAll('-', '')}${String(store.rentals.length + 1).padStart(3, '0')}`,
    crewName: reservation.crewName,
    contactName: reservation.contactName,
    contactPhone: reservation.contactPhone,
    sceneName: reservation.sceneName,
    startDate: reservation.startDate,
    endDate: reservation.endDate,
    status: 'rented',
    rentTotal: reservation.rentTotal,
    depositTotal: reservation.depositTotal,
    compensationTotal: 0,
    paidTotal: 0,
    note: reservation.note,
    createdAt: new Date().toISOString(),
    returnedAt: null,
    items: [],
    reservationId: reservation.id
  };

  for (const resItem of reservation.items) {
    const prop = store.props.find((p) => p.id === resItem.propId);
    if (prop) {
      prop.stockAvailable -= resItem.quantity;
      prop.status = prop.stockAvailable > 0 ? 'available' : 'rented_out';
    }
    rental.items.push({
      ...resItem,
      id: makeId('item'),
      returnCondition: '',
      damageLevel: 'none',
      compensationAmount: 0
    });
  }

  reservation.status = 'converted';
  reservation.reviewedAt = new Date().toISOString();
  reservation.reviewNote = String(payload.reviewNote || '').trim();
  reservation.convertedRentalId = rental.id;

  store.rentals.unshift(rental);

  return { rental, reservation };
}

function rejectReservation(store, reservationId, payload = {}) {
  const reservation = store.reservations.find((r) => r.id === reservationId);
  if (!reservation) {
    throw notFound('预约单不存在');
  }
  if (reservation.status !== 'pending') {
    throw badRequest('只有待审核的预约可以拒绝');
  }
  reservation.status = 'rejected';
  reservation.reviewedAt = new Date().toISOString();
  reservation.reviewNote = String(payload.reviewNote || '').trim();
  return reservation;
}

function convertReservation(store, reservationId) {
  const reservation = store.reservations.find((r) => r.id === reservationId);
  if (!reservation) {
    throw notFound('预约单不存在');
  }
  if (reservation.status !== 'approved') {
    throw badRequest('只有已审核通过的预约可以转租赁单');
  }

  const rental = {
    id: makeId('rental'),
    orderNo: `RO${new Date().toISOString().slice(0, 10).replaceAll('-', '')}${String(store.rentals.length + 1).padStart(3, '0')}`,
    crewName: reservation.crewName,
    contactName: reservation.contactName,
    contactPhone: reservation.contactPhone,
    sceneName: reservation.sceneName,
    startDate: reservation.startDate,
    endDate: reservation.endDate,
    status: 'rented',
    rentTotal: reservation.rentTotal,
    depositTotal: reservation.depositTotal,
    compensationTotal: 0,
    paidTotal: 0,
    note: reservation.note,
    createdAt: new Date().toISOString(),
    returnedAt: null,
    items: [],
    reservationId: reservation.id
  };

  for (const resItem of reservation.items) {
    const prop = store.props.find((p) => p.id === resItem.propId);
    if (prop) {
      if (prop.stockAvailable < resItem.quantity) {
        throw badRequest(`${prop.name} 可租库存不足，无法转单`);
      }
      prop.stockAvailable -= resItem.quantity;
      prop.status = prop.stockAvailable > 0 ? 'available' : 'rented_out';
    }
    rental.items.push({
      ...resItem,
      id: makeId('item'),
      returnCondition: '',
      damageLevel: 'none',
      compensationAmount: 0
    });
  }

  reservation.status = 'converted';
  reservation.convertedRentalId = rental.id;

  store.rentals.unshift(rental);
  return { rental, reservation };
}

function cancelReservation(store, reservationId) {
  const reservation = store.reservations.find((r) => r.id === reservationId);
  if (!reservation) {
    throw notFound('预约单不存在');
  }
  if (reservation.status === 'converted') {
    throw badRequest('已转租赁单的预约不能取消');
  }
  reservation.status = 'cancelled';
  return reservation;
}

function checkAndNotifyWaitlist(store) {
  const notifications = [];
  const pendingReservations = store.reservations.filter((r) => r.status === 'pending');

  for (const reservation of pendingReservations) {
    let allAvailable = true;
    for (const item of reservation.items) {
      const availability = checkAvailability(store, item.propId, reservation.startDate, reservation.endDate, reservation.id);
      if (availability.available < item.quantity) {
        allAvailable = false;
        break;
      }
    }
    if (allAvailable) {
      const existing = store.notifications.find(
        (n) => n.type === 'waitlist' && n.reservationId === reservation.id && !n.read
      );
      if (!existing) {
        const notification = {
          id: makeId('notif'),
          type: 'waitlist',
          reservationId: reservation.id,
          reservationNo: reservation.reservationNo,
          crewName: reservation.crewName,
          message: `预约 ${reservation.reservationNo}（${reservation.crewName}）档期已释放，可安排审核`,
          read: false,
          createdAt: new Date().toISOString()
        };
        store.notifications.unshift(notification);
        notifications.push(notification);
      }
    }
  }
  return notifications;
}

function createProp(store, payload) {
  const prop = {
    id: makeId('prop'),
    code: requireText(payload, 'code'),
    name: requireText(payload, 'name'),
    category: requireText(payload, 'category'),
    replacementValue: toNumber(payload.replacementValue, 'replacementValue'),
    dailyRate: toNumber(payload.dailyRate, 'dailyRate'),
    deposit: toNumber(payload.deposit, 'deposit'),
    stockTotal: toNumber(payload.stockTotal, 'stockTotal'),
    stockAvailable: toNumber(payload.stockTotal, 'stockTotal'),
    conditionNote: String(payload.conditionNote || '').trim(),
    status: 'available',
    createdAt: new Date().toISOString()
  };

  if (store.props.some((item) => item.code === prop.code)) {
    throw badRequest('道具编号已存在');
  }
  if (prop.stockTotal <= 0) {
    throw badRequest('库存数量必须大于 0');
  }

  store.props.unshift(prop);
  return prop;
}

function createRental(store, payload) {
  const days = daysBetween(payload.startDate, payload.endDate);
  const requestItems = Array.isArray(payload.items) ? payload.items : [];
  if (!requestItems.length) {
    throw badRequest('至少选择一个道具');
  }

  const rental = {
    id: makeId('rental'),
    orderNo: `RO${new Date().toISOString().slice(0, 10).replaceAll('-', '')}${String(store.rentals.length + 1).padStart(3, '0')}`,
    crewName: requireText(payload, 'crewName'),
    contactName: requireText(payload, 'contactName'),
    contactPhone: requireText(payload, 'contactPhone'),
    sceneName: requireText(payload, 'sceneName'),
    startDate: requireText(payload, 'startDate'),
    endDate: requireText(payload, 'endDate'),
    status: 'rented',
    rentTotal: 0,
    depositTotal: 0,
    compensationTotal: 0,
    paidTotal: 0,
    note: String(payload.note || '').trim(),
    createdAt: new Date().toISOString(),
    returnedAt: null,
    items: []
  };

  for (const requestItem of requestItems) {
    const prop = store.props.find((item) => item.id === requestItem.propId);
    if (!prop) {
      throw notFound('道具不存在');
    }
    const quantity = toNumber(requestItem.quantity, 'quantity');
    if (quantity <= 0) {
      throw badRequest('租借数量必须大于 0');
    }
    if (prop.stockAvailable < quantity) {
      throw badRequest(`${prop.name} 可租库存不足`, { propId: prop.id });
    }

    const rentAmount = prop.dailyRate * quantity * days;
    const depositAmount = prop.deposit * quantity;
    prop.stockAvailable -= quantity;
    prop.status = prop.stockAvailable > 0 ? 'available' : 'rented_out';

    rental.rentTotal += rentAmount;
    rental.depositTotal += depositAmount;
    rental.items.push({
      id: makeId('item'),
      propId: prop.id,
      propName: prop.name,
      quantity,
      dailyRate: prop.dailyRate,
      deposit: prop.deposit,
      days,
      rentAmount,
      depositAmount,
      returnCondition: '',
      damageLevel: 'none',
      compensationAmount: 0
    });
  }

  store.rentals.unshift(rental);
  return rental;
}

function returnRental(store, rentalId, payload) {
  const rental = store.rentals.find((item) => item.id === rentalId);
  if (!rental) {
    throw notFound('租赁单不存在');
  }
  if (rental.status !== 'rented') {
    throw badRequest('只有租借中的订单可以归还');
  }

  const returns = Array.isArray(payload.items) ? payload.items : [];
  let compensationTotal = 0;

  rental.items = rental.items.map((item) => {
    const prop = store.props.find((current) => current.id === item.propId);
    const input = returns.find((current) => current.itemId === item.id) || {};
    const damageLevel = damageRatios[input.damageLevel] === undefined ? 'none' : input.damageLevel;
    const baseValue = prop?.replacementValue || item.deposit;
    const compensationAmount = Math.min(
      item.depositAmount,
      Math.round(baseValue * item.quantity * damageRatios[damageLevel])
    );
    compensationTotal += compensationAmount;

    if (prop) {
      prop.stockAvailable += item.quantity;
      prop.stockAvailable = Math.min(prop.stockAvailable, prop.stockTotal);
      prop.status = prop.stockAvailable > 0 ? 'available' : 'rented_out';
      if (String(input.returnCondition || '').trim()) {
        prop.conditionNote = String(input.returnCondition).trim();
      }
    }

    return {
      ...item,
      damageLevel,
      compensationAmount,
      returnCondition: String(input.returnCondition || '').trim()
    };
  });

  rental.status = 'returned';
  rental.compensationTotal = compensationTotal;
  rental.paidTotal = toNumber(payload.paidTotal || 0, 'paidTotal');
  rental.returnedAt = new Date().toISOString();

  const notifications = checkAndNotifyWaitlist(store);

  return { rental, notifications };
}

async function handleApi(req, res, pathname) {
  const store = await readStore();
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, name: 'rw-proprent' });
  }
  if (method === 'GET' && pathname === '/api/summary') {
    return sendJson(res, 200, getSummary(store));
  }
  if (method === 'GET' && pathname === '/api/props') {
    return sendJson(res, 200, store.props);
  }
  if (method === 'POST' && pathname === '/api/props') {
    const prop = createProp(store, await readBody(req));
    await writeStore(store);
    return sendJson(res, 201, prop);
  }
  if (method === 'GET' && pathname === '/api/rentals') {
    return sendJson(res, 200, store.rentals.map((rental) => enrichRental(rental, store.props)));
  }
  if (method === 'POST' && pathname === '/api/rentals') {
    const rental = createRental(store, await readBody(req));
    await writeStore(store);
    return sendJson(res, 201, enrichRental(rental, store.props));
  }

  const returnMatch = pathname.match(/^\/api\/rentals\/([^/]+)\/return$/);
  if (method === 'POST' && returnMatch) {
    const result = returnRental(store, returnMatch[1], await readBody(req));
    await writeStore(store);
    return sendJson(res, 200, {
      rental: enrichRental(result.rental, store.props),
      notifications: result.notifications
    });
  }

  if (method === 'GET' && pathname === '/api/reservations') {
    return sendJson(res, 200, store.reservations.map((r) => enrichReservation(r, store.props)));
  }
  if (method === 'POST' && pathname === '/api/reservations') {
    const reservation = createReservation(store, await readBody(req));
    await writeStore(store);
    return sendJson(res, 201, enrichReservation(reservation, store.props));
  }

  const approveMatch = pathname.match(/^\/api\/reservations\/([^/]+)\/approve$/);
  if (method === 'POST' && approveMatch) {
    const result = approveReservation(store, approveMatch[1], await readBody(req));
    await writeStore(store);
    return sendJson(res, 200, {
      rental: enrichRental(result.rental, store.props),
      reservation: enrichReservation(result.reservation, store.props)
    });
  }

  const rejectMatch = pathname.match(/^\/api\/reservations\/([^/]+)\/reject$/);
  if (method === 'POST' && rejectMatch) {
    const reservation = rejectReservation(store, rejectMatch[1], await readBody(req));
    await writeStore(store);
    return sendJson(res, 200, enrichReservation(reservation, store.props));
  }

  const convertMatch = pathname.match(/^\/api\/reservations\/([^/]+)\/convert$/);
  if (method === 'POST' && convertMatch) {
    const result = convertReservation(store, convertMatch[1]);
    await writeStore(store);
    return sendJson(res, 200, {
      rental: enrichRental(result.rental, store.props),
      reservation: enrichReservation(result.reservation, store.props)
    });
  }

  const cancelMatch = pathname.match(/^\/api\/reservations\/([^/]+)\/cancel$/);
  if (method === 'POST' && cancelMatch) {
    const reservation = cancelReservation(store, cancelMatch[1]);
    await writeStore(store);
    return sendJson(res, 200, enrichReservation(reservation, store.props));
  }

  const availMatch = pathname.match(/^\/api\/props\/([^/]+)\/availability$/);
  if (method === 'GET' && availMatch) {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const startDate = url.searchParams.get('startDate');
    const endDate = url.searchParams.get('endDate');
    if (!startDate || !endDate) {
      throw badRequest('请提供 startDate 和 endDate 参数');
    }
    const availability = checkAvailability(store, availMatch[1], startDate, endDate);
    return sendJson(res, 200, availability);
  }

  if (method === 'GET' && pathname === '/api/notifications') {
    return sendJson(res, 200, store.notifications);
  }

  const notifReadMatch = pathname.match(/^\/api\/notifications\/([^/]+)\/read$/);
  if (method === 'POST' && notifReadMatch) {
    const notification = store.notifications.find((n) => n.id === notifReadMatch[1]);
    if (!notification) {
      throw notFound('通知不存在');
    }
    notification.read = true;
    await writeStore(store);
    return sendJson(res, 200, notification);
  }

  if (method === 'POST' && pathname === '/api/notifications/read-all') {
    store.notifications.forEach((n) => (n.read = true));
    await writeStore(store);
    return sendJson(res, 200, { ok: true });
  }

  throw notFound('接口不存在');
}

async function serveStatic(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.normalize(path.join(frontendRoot, safePath));
  if (!filePath.startsWith(frontendRoot)) {
    throw notFound('文件不存在');
  }

  const info = await stat(filePath).catch(() => null);
  if (!info || !info.isFile()) {
    throw notFound('文件不存在');
  }

  const ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
  createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url.pathname);
      return;
    }
    await serveStatic(req, res, decodeURIComponent(url.pathname));
  } catch (error) {
    const statusCode = error.statusCode || 500;
    sendJson(res, statusCode, {
      message: error.message || '服务异常',
      details: error.details || undefined
    });
  }
});

server.listen(port, () => {
  console.log(`rw-proprent is running at http://localhost:${port}`);
});
