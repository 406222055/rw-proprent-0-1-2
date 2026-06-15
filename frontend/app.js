const moneyFormatter = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'CNY',
  maximumFractionDigits: 0
});

const state = {
  props: [],
  rentals: [],
  reservations: [],
  notifications: [],
  summary: {},
  reservationTab: 'all'
};

const damageLabels = {
  none: '无损',
  minor: '轻微磨损',
  moderate: '中度损坏',
  severe: '严重损坏',
  lost: '丢失'
};

const reservationStatusLabels = {
  pending: '待审核',
  approved: '已审核',
  converted: '已转单',
  rejected: '已拒绝',
  cancelled: '已取消'
};

const api = {
  async get(path) {
    const response = await fetch(path);
    return parseResponse(response);
  },
  async post(path, payload) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return parseResponse(response);
  }
};

async function parseResponse(response) {
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.message || '请求失败');
    error.details = data.details;
    throw error;
  }
  return data;
}

function money(value) {
  return moneyFormatter.format(Number(value || 0));
}

function toast(message) {
  const target = document.querySelector('#toast');
  target.textContent = message;
  target.classList.add('show');
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => target.classList.remove('show'), 2400);
}

async function loadData() {
  const [summary, props, rentals, reservations, notifications] = await Promise.all([
    api.get('/api/summary'),
    api.get('/api/props'),
    api.get('/api/rentals'),
    api.get('/api/reservations'),
    api.get('/api/notifications')
  ]);
  state.summary = summary;
  state.props = props;
  state.rentals = rentals;
  state.reservations = reservations;
  state.notifications = notifications;
  renderAll();
}

function renderAll() {
  renderSummary();
  renderActiveRentals();
  renderStockAlerts();
  renderProps();
  renderRentalPicker();
  renderRentals();
  renderReturns();
  renderReservationPicker();
  renderReservations();
  renderNotifications();
}

function renderSummary() {
  const cards = [
    ['道具种类', state.summary.propCount],
    ['可租库存', state.summary.availableUnits],
    ['租借中订单', state.summary.activeRentalCount],
    ['待审核预约', state.summary.pendingReservationCount || 0],
    ['待收赔付', money(state.summary.compensationReceivable)]
  ];
  document.querySelector('#summaryCards').innerHTML = cards
    .map(([label, value]) => `<article class="metric"><span>${label}</span><strong>${value}</strong></article>`)
    .join('');
}

function renderActiveRentals() {
  const active = state.rentals.filter((rental) => rental.status === 'rented');
  document.querySelector('#activeRentalRows').innerHTML = active.length
    ? active
        .map(
          (rental) => `
          <tr>
            <td>${rental.orderNo}</td>
            <td>${rental.crewName}</td>
            <td>${rental.sceneName}</td>
            <td>${money(rental.rentTotal)}</td>
            <td>${money(rental.depositTotal)}</td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="5" class="empty">暂无待归还订单</td></tr>';
}

function renderStockAlerts() {
  const alerts = state.props.filter((prop) => prop.stockAvailable <= Math.max(1, Math.floor(prop.stockTotal * 0.25)));
  document.querySelector('#stockAlerts').innerHTML = alerts.length
    ? alerts
        .map(
          (prop) => `
          <article class="alert-item">
            <strong>${prop.name}</strong>
            <div class="meta">可租 ${prop.stockAvailable} / 总库存 ${prop.stockTotal}，编号 ${prop.code}</div>
          </article>`
        )
        .join('')
    : '<div class="empty">库存状态正常</div>';
}

function renderProps() {
  document.querySelector('#propCards').innerHTML = state.props
    .map(
      (prop) => `
      <article class="prop-card">
        <header>
          <div>
            <strong>${prop.name}</strong>
            <div class="meta">${prop.code} · ${prop.category}</div>
          </div>
          <span class="tag ${prop.stockAvailable === 0 ? 'danger' : ''}">可租 ${prop.stockAvailable}/${prop.stockTotal}</span>
        </header>
        <div class="line-list">
          <span>日租金 <span class="money">${money(prop.dailyRate)}</span>，押金 <span class="money">${money(prop.deposit)}</span></span>
          <span>替换价 ${money(prop.replacementValue)}</span>
          <span>${prop.conditionNote || '暂无成色备注'}</span>
        </div>
      </article>`
    )
    .join('');
}

function renderRentalPicker() {
  const availableProps = state.props.filter((prop) => prop.stockAvailable > 0);
  document.querySelector('#rentalPropPicker').innerHTML = availableProps.length
    ? availableProps
        .map(
          (prop) => `
        <label class="picker-item">
          <span>
            <strong>${prop.name}</strong>
            <span class="meta">${prop.code} · ${money(prop.dailyRate)}/天 · 可租 ${prop.stockAvailable}</span>
          </span>
          <input type="number" min="0" max="${prop.stockAvailable}" value="0" data-prop-id="${prop.id}" />
        </label>`
        )
        .join('')
    : '<div class="empty">暂无可租道具</div>';
}

function renderRentals() {
  document.querySelector('#rentalCards').innerHTML = state.rentals.length
    ? state.rentals
        .map(
          (rental) => `
      <article class="rental-card">
        <header>
          <div>
            <strong>${rental.orderNo}</strong>
            <div class="meta">${rental.crewName} · ${rental.sceneName}</div>
          </div>
          <span class="tag ${rental.status === 'returned' ? '' : 'warn'}">${rental.status === 'returned' ? '已归还' : '租借中'}</span>
        </header>
        <div class="line-list">
          <span>${rental.startDate} 至 ${rental.endDate}</span>
          <span>${rental.items.map((item) => `${item.propName} x${item.quantity}`).join('，')}</span>
          <span>租金 <span class="money">${money(rental.rentTotal)}</span>，押金 <span class="money">${money(rental.depositTotal)}</span>，赔付 <span class="money">${money(rental.compensationTotal)}</span></span>
        </div>
      </article>`
        )
        .join('')
    : '<div class="empty">暂无租赁单</div>';
}

function renderReturns() {
  const active = state.rentals.filter((rental) => rental.status === 'rented');
  document.querySelector('#returnCards').innerHTML = active.length
    ? active
        .map(
          (rental) => `
      <form class="return-card" data-rental-id="${rental.id}">
        <header>
          <div>
            <strong>${rental.orderNo}</strong>
            <div class="meta">${rental.crewName} · 押金 ${money(rental.depositTotal)}</div>
          </div>
          <span class="tag warn">待验损</span>
        </header>
        ${rental.items
          .map(
            (item) => `
          <div class="return-item" data-item-id="${item.id}">
            <div>
              <strong>${item.propName} x${item.quantity}</strong>
              <div class="meta">单项押金 ${money(item.depositAmount)}</div>
            </div>
            <label>损耗程度
              <select name="damageLevel">
                ${Object.entries(damageLabels)
                  .map(([value, label]) => `<option value="${value}">${label}</option>`)
                  .join('')}
              </select>
            </label>
            <label>归还备注<input name="returnCondition" placeholder="划痕、缺件或已清点" /></label>
          </div>`
          )
          .join('')}
        <div class="actions">
          <label>已收赔付款<input name="paidTotal" type="number" min="0" value="0" /></label>
          <button type="submit" class="primary-action">确认归还</button>
        </div>
      </form>`
        )
        .join('')
    : '<div class="empty">当前没有待归还订单</div>';

  document.querySelectorAll('.return-card').forEach((form) => {
    form.addEventListener('submit', handleReturnSubmit);
  });
}

function renderReservationPicker() {
  const props = state.props;
  document.querySelector('#reservationPropPicker').innerHTML = props.length
    ? props
        .map(
          (prop) => `
        <label class="picker-item">
          <span>
            <strong>${prop.name}</strong>
            <span class="meta">${prop.code} · ${money(prop.dailyRate)}/天 · 总库存 ${prop.stockTotal}</span>
          </span>
          <input type="number" min="0" max="${prop.stockTotal}" value="0" data-prop-id="${prop.id}" />
        </label>`
        )
        .join('')
    : '<div class="empty">暂无道具</div>';
}

function renderReservations() {
  const list = state.reservationTab === 'all'
    ? state.reservations
    : state.reservations.filter((r) => r.status === state.reservationTab);

  document.querySelector('#reservationCards').innerHTML = list.length
    ? list.map(renderReservationCard).join('')
    : '<div class="empty">暂无预约记录</div>';

  bindReservationActions();
}

function renderReservationCard(reservation) {
  const statusClass = reservation.status === 'pending' ? 'warn'
    : reservation.status === 'converted' ? 'success'
    : reservation.status === 'rejected' ? 'danger'
    : '';

  const actions = [];
  if (reservation.status === 'pending') {
    actions.push(`<button class="primary-action small" data-action="approve" data-id="${reservation.id}">审核通过</button>`);
    actions.push(`<button class="secondary-action small" data-action="reject" data-id="${reservation.id}">拒绝</button>`);
  }
  if (reservation.status === 'pending') {
    actions.push(`<button class="text-btn small" data-action="cancel" data-id="${reservation.id}">取消</button>`);
  }
  if (reservation.status === 'converted' && reservation.convertedRentalId) {
    actions.push(`<span class="meta">已生成租赁单</span>`);
  }

  return `
    <article class="reservation-card" data-id="${reservation.id}">
      <header>
        <div>
          <strong>${reservation.reservationNo}</strong>
          <div class="meta">${reservation.crewName} · ${reservation.sceneName}</div>
        </div>
        <span class="tag ${statusClass}">${reservationStatusLabels[reservation.status]}</span>
      </header>
      <div class="line-list">
        <span>使用日期：${reservation.startDate} 至 ${reservation.endDate}</span>
        <span>${reservation.items.map((item) => `${item.propName} x${item.quantity}`).join('，')}</span>
        <span>预计租金 <span class="money">${money(reservation.rentTotal)}</span>，押金 <span class="money">${money(reservation.depositTotal)}</span></span>
        ${reservation.reviewNote ? `<span class="meta">审核意见：${reservation.reviewNote}</span>` : ''}
      </div>
      <div class="card-actions">
        ${actions.join('')}
      </div>
    </article>`;
}

function bindReservationActions() {
  document.querySelectorAll('[data-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.action;
      const id = btn.dataset.id;
      try {
        if (action === 'approve') {
          if (!confirm('审核通过后将自动生成正式租赁单并扣减库存，确定继续吗？')) return;
          const result = await api.post(`/api/reservations/${id}/approve`, {});
          toast(`审核通过，已生成租赁单 ${result.rental.orderNo}`);
        } else if (action === 'reject') {
          const note = prompt('请输入拒绝原因：') || '';
          await api.post(`/api/reservations/${id}/reject`, { reviewNote: note });
          toast('预约已拒绝');
        } else if (action === 'cancel') {
          if (!confirm('确定取消此预约吗？')) return;
          await api.post(`/api/reservations/${id}/cancel`);
          toast('预约已取消');
        }
        await loadData();
      } catch (error) {
        if (error.details && error.details.conflicts) {
          showConflictModal(error.details.conflicts);
        } else if (error.details && error.details.shortages) {
          showShortageModal(error.details.shortages);
        } else {
          toast(error.message);
        }
      }
    });
  });
}

function renderNotifications() {
  const unread = state.notifications.filter((n) => !n.read);
  const badge = document.querySelector('#notificationBadge');
  if (unread.length > 0) {
    badge.style.display = 'flex';
    badge.textContent = unread.length > 9 ? '9+' : unread.length;
  } else {
    badge.style.display = 'none';
  }

  const list = document.querySelector('#notificationList');
  if (!state.notifications.length) {
    list.innerHTML = '<div class="empty">暂无通知</div>';
    return;
  }

  list.innerHTML = state.notifications
    .map(
      (n) => `
      <div class="notification-item ${n.read ? 'read' : 'unread'}" data-id="${n.id}">
        <div class="notif-content">
          <strong>${n.type === 'waitlist' ? '⏰ 档期释放' : '📢 通知'}</strong>
          <p>${n.message}</p>
          <span class="meta">${new Date(n.createdAt).toLocaleString('zh-CN')}</span>
        </div>
      </div>`
    )
    .join('');
}

function showConflictModal(conflicts) {
  const html = conflicts
    .map(
      (c) => `
    <div class="conflict-item">
      <h4>${c.propName} <span class="tag danger">缺口 ${c.requested - c.available} 件</span></h4>
      <p>总库存 ${c.total} 件，已占用 ${c.reserved} 件，可排 ${c.available} 件，申请 ${c.requested} 件</p>
      <div class="conflict-sources">
        <div class="subhead">冲突来源：</div>
        ${c.conflictSources
          .map(
            (s) => `
          <div class="conflict-source">
            <span class="tag ${s.type === 'rental' ? 'warn' : 'info'}">${s.type === 'rental' ? '租赁单' : '预约单'}</span>
            <span>${s.orderNo || s.reservationNo} - ${s.crewName}</span>
            <span class="meta">${s.startDate} ~ ${s.endDate}，占 ${s.quantity} 件</span>
          </div>`
          )
          .join('')}
      </div>
    </div>`
    )
    .join('');

  document.querySelector('#conflictDetails').innerHTML = html;
  document.querySelector('#conflictModal h3').textContent = '档期冲突详情';
  document.querySelector('#conflictModal').classList.remove('hidden');
}

function hideConflictModal() {
  document.querySelector('#conflictModal').classList.add('hidden');
  document.querySelector('#conflictModal h3').textContent = '档期冲突详情';
}

function showShortageModal(shortages) {
  const html = shortages
    .map(
      (s) => `
    <div class="conflict-item">
      <h4>${s.propName} <span class="tag danger">库存不足</span></h4>
      <p>总库存 ${s.stockTotal} 件，当前可租 ${s.stockAvailable} 件，申请 ${s.requested} 件</p>
      <p class="meta">${s.reason}</p>
      <p class="meta">请先归还相关租赁单或调整预约数量后再审核。</p>
    </div>`
    )
    .join('');

  document.querySelector('#conflictDetails').innerHTML = html;
  document.querySelector('#conflictModal h3').textContent = '库存不足，无法审核';
  document.querySelector('#conflictModal').classList.remove('hidden');
}

function toggleNotificationPanel() {
  const panel = document.querySelector('#notificationPanel');
  panel.classList.toggle('hidden');
}

function bindNavigation() {
  document.querySelectorAll('.nav-item').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach((item) => item.classList.remove('active'));
      document.querySelectorAll('.view').forEach((view) => view.classList.remove('active'));
      button.classList.add('active');
      document.querySelector(`#${button.dataset.view}`).classList.add('active');
    });
  });
}

function bindReservationTabs() {
  document.querySelectorAll('#reservationTabs .tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#reservationTabs .tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.reservationTab = btn.dataset.status;
      renderReservations();
    });
  });
}

function formDataToObject(form) {
  return Object.fromEntries(new FormData(form).entries());
}

async function handlePropSubmit(event) {
  event.preventDefault();
  const payload = formDataToObject(event.currentTarget);
  await api.post('/api/props', payload);
  event.currentTarget.reset();
  toast('道具已入库');
  await loadData();
}

async function handleRentalSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = formDataToObject(form);
  payload.items = [...document.querySelectorAll('#rentalPropPicker input')]
    .map((input) => ({ propId: input.dataset.propId, quantity: Number(input.value) }))
    .filter((item) => item.quantity > 0);

  await api.post('/api/rentals', payload);
  form.reset();
  toast('租赁单已生成，库存已占用');
  await loadData();
}

async function handleReservationSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = formDataToObject(form);
  payload.items = [...document.querySelectorAll('#reservationPropPicker input')]
    .map((input) => ({ propId: input.dataset.propId, quantity: Number(input.value) }))
    .filter((item) => item.quantity > 0);

  try {
    await api.post('/api/reservations', payload);
    form.reset();
    toast('预约已提交，请等待审核');
    await loadData();
  } catch (error) {
    if (error.details && error.details.conflicts) {
      showConflictModal(error.details.conflicts);
    } else {
      toast(error.message);
    }
  }
}

async function handleReturnSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = {
    paidTotal: Number(new FormData(form).get('paidTotal') || 0),
    items: [...form.querySelectorAll('.return-item')].map((row) => ({
      itemId: row.dataset.itemId,
      damageLevel: row.querySelector('[name="damageLevel"]').value,
      returnCondition: row.querySelector('[name="returnCondition"]').value
    }))
  };

  const result = await api.post(`/api/rentals/${form.dataset.rentalId}/return`, payload);
  if (result.notifications && result.notifications.length) {
    toast(`归还已确认，有 ${result.notifications.length} 个预约档期已释放`);
  } else {
    toast('归还已确认，赔付金额已计算');
  }
  await loadData();
}

async function handleMarkAllRead() {
  await api.post('/api/notifications/read-all', {});
  await loadData();
  toast('已全部标记为已读');
}

function bindForms() {
  document.querySelector('#refreshBtn').addEventListener('click', loadData);
  document.querySelector('#propForm').addEventListener('submit', (event) => {
    handlePropSubmit(event).catch((error) => toast(error.message));
  });
  document.querySelector('#rentalForm').addEventListener('submit', (event) => {
    handleRentalSubmit(event).catch((error) => toast(error.message));
  });
  document.querySelector('#reservationForm').addEventListener('submit', (event) => {
    handleReservationSubmit(event).catch((error) => {
      if (error.details && error.details.conflicts) {
        showConflictModal(error.details.conflicts);
      } else {
        toast(error.message);
      }
    });
  });
  document.querySelector('#notificationBtn').addEventListener('click', toggleNotificationPanel);
  document.querySelector('#markAllReadBtn').addEventListener('click', handleMarkAllRead);
  document.querySelector('#closeConflictModal').addEventListener('click', hideConflictModal);
  document.querySelector('#closeConflictBtn').addEventListener('click', hideConflictModal);
  document.querySelector('#conflictModal').addEventListener('click', (e) => {
    if (e.target.id === 'conflictModal') hideConflictModal();
  });
}

bindNavigation();
bindForms();
bindReservationTabs();
loadData().catch((error) => toast(error.message));
