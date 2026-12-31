'use strict';

const $ = id => document.getElementById(id);
function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

const paths = {
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  down: 'M4 8l8 8 8-8',
  user: 'M18 7a6 6 0 1 1-12 0 6 6 0 0 1 12 0M2 23a10 9 0 0 1 20 0',
  eye: 'M1 12Q12-5 23 12 12 29 1 12ZM16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  close: 'M5 5l14 14M19 5 5 19',
  search: 'M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-2 6 6 6',
  play: 'M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM10 8l6 4-6 4Z',
  pin: 'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  for (const [key, value] of Object.entries({
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  })) svg.setAttribute(key, value);
  svg.classList.add('study-icon');
  svg.append(path);
  return svg;
}
document.querySelectorAll('[data-icon]').forEach(node => node.append(icon(node.dataset.icon)));
function button(label, action, cls) {
  const node = el('button', cls, label);
  node.type = 'button';
  node.onclick = action;
  return node;
}

let user = null;
let session = new AbortController();
let searchRequest;
let calendarRequest;
let activeVideo;
const imageUrls = new Set();
const positions = new Map();
const sessionEvents = 'BroadcastChannel' in window ? new BroadcastChannel('gewu-study-session') : null;
if (sessionEvents) sessionEvents.onmessage = () => {
  if (user) signedOut('其他页面已更改登录状态，请重新登录。');
};

function resetQuestions() {
  searchRequest?.abort();
  searchRequest = null;
  $('more').onclick = null;
  stopVideo();
  $('results').replaceChildren();
  $('feedback').textContent = '';
  $('more').hidden = true;
  imageUrls.forEach(url => URL.revokeObjectURL(url));
  imageUrls.clear();
}
function resetSession() {
  session.abort();
  session = new AbortController();
  calendarRequest?.abort();
  resetQuestions();
  renderFilters();
  positions.clear();
  user = null;
  $('settings').close();
  $('workspace').hidden = $('schedule').hidden = $('bank').hidden = true;
  $('week').replaceChildren();
  $('lessons').replaceChildren();
  $('nickname').textContent = $('identity').textContent = '';
  $('toast').hidden = true;
  $('query').value = '';
  $('profile').reset();
  $('login').reset();
  setRevealed(false);
}
function signedOut(message = '') {
  resetSession();
  $('loading').hidden = true;
  $('login-error').textContent = message;
  $('gate').hidden = false;
}
async function api(route, method = 'GET', data, signal = session.signal) {
  let response, payload;
  try {
    response = await fetch('./api/' + route, {
      method, signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
      headers: data ? { 'Content-Type': 'application/json', 'X-Study-Request': '1' } : {},
      body: data ? JSON.stringify(data) : undefined,
    });
    payload = await response.json();
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error('暂时无法连接，请检查网络后重试。');
  }
  if (signal.aborted) throw new DOMException('', 'AbortError');
  if (!response.ok || !payload.ok) {
    if (response.status === 401 && user) signedOut('登录已过期，请重新登录。');
    throw new Error(payload.error || '操作未完成，请重试。');
  }
  return payload;
}
function showNickname() {
  $('nickname').textContent = user.nickname || (user.role === 'owner' ? '老师' : user.login);
}
function activate(nextUser) {
  resetSession();
  user = nextUser;
  showNickname();
  $('loading').hidden = $('gate').hidden = true;
  if (user.mustChange) return openProfile();
  $('workspace').hidden = false;
  $('tabs').hidden = user.role !== 'owner';
  $('query').placeholder = user.role === 'owner' ? '输入题干、关键词或讲义名' : '输入题干或关键词';
  showPage(user.role === 'owner');
}
function setRevealed(on) {
  $('password').type = on ? 'text' : 'password';
  $('reveal').setAttribute('aria-pressed', String(on));
  $('reveal').setAttribute('aria-label', on ? '隐藏密码' : '显示密码');
}
$('reveal').onclick = () => setRevealed($('password').type === 'password');
$('login').onsubmit = async event => {
  event.preventDefault();
  const submit = $('login').querySelector('[type=submit]');
  submit.disabled = true;
  $('login-error').textContent = '';
  try {
    const { user } = await api('login', 'POST', {
      login: $('account').value.trim(), password: $('password').value, remember: $('remember').checked,
    });
    sessionEvents?.postMessage('changed');
    activate(user);
  } catch (error) {
    $('login-error').textContent = error.message;
  } finally { submit.disabled = false; }
};

function updateConfirm() {
  $('confirm').required = user.mustChange || Boolean($('new-password').value);
  $('confirm-group').hidden = !$('confirm').required;
}
function openProfile() {
  activeVideo?.video.pause();
  $('profile').reset();
  $('profile-error').textContent = '';
  $('identity').textContent = '账号 ' + user.login;
  $('alias').value = user.nickname || '';
  $('close').hidden = $('new-password').required = user.mustChange;
  $('title').textContent = user.mustChange ? '首次登录，请修改密码' : '账号设置';
  $('new-password').placeholder = user.mustChange ? '10 至 128 个字符' : '10 至 128 个字符，留空不修改';
  updateConfirm();
  $('settings').showModal();
  if (user.mustChange) $('current').focus();
}
$('new-password').oninput = updateConfirm;
$('account-menu').onclick = openProfile;
$('settings').oncancel = event => {
  if (user?.mustChange || $('logout').disabled) event.preventDefault();
};
$('close').onclick = () => $('settings').close();
$('settings').onclose = () => $('profile').reset();
function setSaving(on) {
  for (const btn of $('settings').querySelectorAll('button')) btn.disabled = on;
}
$('logout').onclick = async () => {
  setSaving(true);
  try {
    await api('logout', 'POST', {});
    sessionEvents?.postMessage('changed');
    signedOut();
  } catch (error) {
    $('profile-error').textContent = error.message;
  } finally { setSaving(false); }
};
$('profile').onsubmit = async event => {
  event.preventDefault();
  const nickname = $('alias').value.trim();
  const newPassword = $('new-password').value;
  const changes = { password: $('current').value };
  $('profile-error').textContent = '';
  setSaving(true);
  try {
    if (nickname !== (user.nickname || '')) changes.nickname = nickname;
    if (newPassword) {
      if ($('confirm').value !== newPassword) throw new Error('两次输入的新密码不一致。');
      changes.newPassword = newPassword;
    } else if (!('nickname' in changes)) throw new Error('请填写新的昵称或密码。');
    const result = await api('profile', 'PATCH', changes);
    sessionEvents?.postMessage('changed');
    $('settings').close();
    if (user.mustChange || result.user.mustChange) activate(result.user);
    else {
      user = result.user;
      showNickname();
    }
    $('toast').textContent = '账号设置已更新';
    $('toast').hidden = false;
    setTimeout(() => { $('toast').hidden = true; }, 2200);
  } catch (error) {
    $('profile-error').textContent = error.message;
  } finally { setSaving(false); }
};

function showPage(schedule) {
  const showSchedule = schedule && user?.role === 'owner';
  $('bank').hidden = showSchedule;
  $('schedule').hidden = !showSchedule;
  $(showSchedule ? 'questions' : 'timetable').removeAttribute('aria-current');
  $(showSchedule ? 'timetable' : 'questions').setAttribute('aria-current', 'page');
  if (showSchedule) {
    stopVideo();
    loadWeek(shanghaiDate());
  } else if (!searchRequest) {
    findQuestions({}, 1);
  }
}
$('timetable').onclick = () => showPage(true);
$('questions').onclick = () => showPage(false);

const DAY = 86400000;
const days = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const statusNames = {
  1: '已排课', 2: '已完成', 3: '已取消', 4: '请假',
  scheduled: '已排课', planned: '已排课', completed: '已完成', cancelled: '已取消', leave: '请假',
};
const dayString = ms => new Date(ms).toISOString().slice(0, 10);
const shanghaiDate = (at = Date.now()) => Date.parse(dayString(new Date(at).valueOf() + 8 * 3600000));
const timeText = at => new Date(new Date(at).valueOf() + 8 * 3600000).toISOString().slice(11, 16);
let selectedDay;
function renderDay(day, rows) {
  selectedDay = day;
  const [year, month] = dayString(day).split('-');
  $('month').textContent = year + ' 年 ' + Number(month) + ' 月';
  for (const node of $('week').children) node.setAttribute('aria-pressed', String(node.dataset.date === dayString(day)));
  $('lessons').replaceChildren();
  if (!rows.length) $('lessons').append(el('p', '', '当天没有课程'));
  for (const item of rows) {
    const row = el('div', 'lesson');
    const when = el('time', '', timeText(item.startAt));
    if (item.endAt) when.append(el('small', '', timeText(item.endAt)));
    const course = el('div', '', item.courseName || '课程');
    if (item.roomDisplay) {
      const room = el('small', '', item.roomDisplay);
      room.prepend(icon('pin'));
      course.append(room);
    }
    row.append(when, course, el('small', '', statusNames[String(item.status).toLowerCase()] || ''));
    $('lessons').append(row);
  }
}
async function loadWeek(day) {
  calendarRequest?.abort();
  calendarRequest = new AbortController();
  const { signal } = calendarRequest;
  const start = day - ((new Date(day).getUTCDay() + 6) % 7) * DAY;
  selectedDay = day;
  $('week').replaceChildren();
  renderDay(day, []);
  $('lessons').replaceChildren(el('p', '', '正在读取课表…'));
  try {
    const { schedules } = await api('schedule?from=' + dayString(start) + '&to=' + dayString(start + 7 * DAY), 'GET', null, signal);
    const ordered = schedules.slice().sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
    days.forEach((name, index) => {
      const date = start + index * DAY;
      const rows = ordered.filter(item => shanghaiDate(item.startAt) === date);
      const node = button(name, () => renderDay(date, rows), rows.length ? 'scheduled' : '');
      node.dataset.date = dayString(date);
      node.setAttribute('aria-label', dayString(date) + ' ' + name + '，' + rows.length + ' 节课');
      if (date === shanghaiDate()) node.setAttribute('aria-current', 'date');
      node.append(el('strong', '', new Date(date).getUTCDate()));
      $('week').append(node);
      node.setAttribute('aria-pressed', String(date === day));
      if (date === day) renderDay(date, rows);
    });
  } catch (error) {
    if (!signal.aborted) $('lessons').replaceChildren(el('p', '', error.message), button('重新加载', () => loadWeek(day)));
  }
}
$('prev').onclick = () => loadWeek(selectedDay - 7 * DAY);
$('next').onclick = () => loadWeek(selectedDay + 7 * DAY);
$('today').onclick = () => loadWeek(shanghaiDate());

// Keep a single decoder and in-memory resume positions only for this signed-in visit.
function stopVideo() {
  if (!activeVideo) return;
  const { video, panel, control } = activeVideo;
  activeVideo = null;
  video.pause();
  video.removeAttribute('src');
  video.load();
  panel.remove();
  control.setAttribute('aria-expanded', 'false');
}
function toggleVideo(article, control, path) {
  const wasOpen = control === activeVideo?.control;
  stopVideo();
  if (wasOpen) return;
  const panel = el('div', 'player');
  const screen = el('div', 'screen');
  const video = el('video');
  activeVideo = { video, panel, control };
  control.setAttribute('aria-expanded', 'true');
  video.controls = true;
  video.playsInline = true;
  video.disablePictureInPicture = true;
  video.setAttribute('controlslist', 'nodownload noremoteplayback');
  video.setAttribute('aria-label', '视频讲解');
  video.preload = 'metadata';
  const error = el('p', 'error');
  const speed = el('select');
  speed.setAttribute('aria-label', '播放速度');
  for (const n of [0.75, 1, 1.25, 1.5, 1.75, 2]) speed.add(new Option(n + '×', n));
  speed.value = '1';
  speed.onchange = () => { video.playbackRate = Number(speed.value); };
  video.onratechange = () => { speed.value = String(video.playbackRate); };
  video.onloadedmetadata = () => {
    const position = positions.get(path);
    if (position && position < video.duration - 2) video.currentTime = position;
  };
  video.ontimeupdate = () => {
    if (activeVideo?.video !== video || !video.readyState) return;
    if (video.ended) positions.delete(path);
    else positions.set(path, video.currentTime);
    if (positions.size > 60) positions.delete(positions.keys().next().value);
  };
  video.onerror = () => {
    if (activeVideo?.video !== video) return;
    error.replaceChildren('视频暂时无法播放。', button('重试', () => {
      error.replaceChildren();
      video.load();
    }));
    api('me').catch(() => {});
  };
  const tools = el('div', 'tools');
  tools.append(button('后退 10 秒', () => { video.currentTime = Math.max(0, video.currentTime - 10); }),
    button('前进 10 秒', () => { video.currentTime = Math.min(video.duration || 0, video.currentTime + 10); }), speed);
  screen.append(video, el('span', '', user.role === 'owner' ? '格物工坊' : user.login));
  panel.append(screen, tools, error);
  article.append(panel);
  video.src = './api/' + path + '/video';
  video.play().catch(() => {});
  panel.scrollIntoView({ block: 'nearest' });
}

async function loadImage(placeholder, path, alt, signal, width, height) {
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      if (signal.aborted) return;
      const response = await fetch('./api/' + path, {
        signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
      });
      if (signal.aborted) return;
      if (response.status === 401) return signedOut('登录已过期，请重新登录。');
      if (response.status === 202) {
        await new Promise(resolve => setTimeout(resolve, Math.min(4000, 600 * (2 ** attempt))));
        continue;
      }
      if (!response.ok || !/^image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;|$)/i.test(response.headers.get('Content-Type'))) break;
      const blob = await response.blob();
      if (signal.aborted) return;
      const url = URL.createObjectURL(blob);
      imageUrls.add(url);
      const img = el('img');
      img.alt = alt || '题图';
      if (width > 0 && width <= 10000) {
        // Preserve fractional Word dimensions as max-width shrinks the drawing.
        img.style.width = width + 'px';
        if (height > 0 && height <= 10000) {
          img.style.aspectRatio = width + ' / ' + height;
          img.style.objectFit = 'fill';
        }
      }
      img.onload = () => placeholder.replaceWith(img);
      img.onerror = () => { placeholder.textContent = '题图加载失败，点击重试'; };
      img.src = url;
      return;
    }
  } catch { /* Retry explicitly after the bounded queue wait. */ }
  if (!signal.aborted) placeholder.textContent = '题图加载失败，点击重试';
}

// The shared renderer emits HTML. Only reconstruct its document elements and
// formula source, never imported links, CSS, event attributes or media URLs.
const allowedTags = new Set('p br strong b em i u s sub sup ul ol li blockquote code pre hr table thead tbody tr td th span h1 h2 h3 h4 h5 h6'.split(' '));
function rich(html, path) {
  const holder = el('div', 'rich');
  const template = el('template');
  // The document renderer emits escaped text and double-quoted attributes.
  // Discard inline formatting before even the inert parse (strict style CSP).
  template.innerHTML = (html || '').replace(/ style="[^"]*"/g, '');
  const { signal } = searchRequest;
  function copy(source, target) {
    for (const child of source.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const value = child.data.replace(/(\d) +(?=(?:[kMGTmμµnpc]?(?:mol|Hz|Pa|m|g|s|A|K|N|J|W|V|Ω|F|H|C|T|L)|°C)(?![A-Za-z]))/g, '$1\u00a0');
        target.append(value);
        continue;
      }
      const tag = child.localName;
      if (tag === 'img') {
        const key = /^question-asset:\/\/([a-f0-9]{64})$/i.exec(child.getAttribute('src'))?.[1];
        if (!key) continue;
        const width = Number(child.getAttribute('width'));
        const height = Number(child.getAttribute('height'));
        const placeholder = button('正在加载题图…', async () => {
          placeholder.disabled = true;
          placeholder.textContent = '正在加载题图…';
          await loadImage(placeholder, path + '/assets/' + encodeURIComponent(key), child.alt, signal, width, height);
          placeholder.disabled = false;
        }, 'bare');
        target.append(placeholder);
        placeholder.click();
      } else if (tag === 'span' && child.className === 'question-formula' && child.hasAttribute('data-latex')) {
        const latex = child.getAttribute('data-latex');
        const node = el('span', 'question-formula');
        node.dataset.latex = latex;
        if (!latex.trim()) {
          node.textContent = '[公式待补全]';
          node.setAttribute('role', 'status');
          target.append(node);
          continue;
        }
        try {
          window.physicsKaTeX.renderQuestionMath(window.katex, node, latex);
        } catch {
          node.textContent = latex;
        }
        target.append(node);
      } else if (allowedTags.has(tag)) {
        const node = el(tag);
        if (tag === 'td' || tag === 'th') {
          node.colSpan = child.colSpan;
          node.rowSpan = child.rowSpan;
        }
        if (tag === 'ol') node.start = child.start;
        copy(child, node);
        target.append(node);
      } else if (tag === 'a') copy(child, target);
    }
  }
  copy(template.content, holder);
  return holder;
}
function appendLecturePlacements(article, placements) {
  if (user?.role !== 'owner' || !Array.isArray(placements)) return;
  const labels = placements.map(window.questionDisplay.lecturePlacementLabel).filter(Boolean);
  if (!labels.length) return;
  const list = el('ul', 'lecture-placements');
  list.setAttribute('aria-label', '讲义归属');
  for (const label of labels) list.append(el('li', '', label));
  if (labels.length <= 3) article.append(list);
  else {
    const details = el('details', 'lecture-details');
    details.append(el('summary', '', '讲义归属（' + labels.length + '）'), list);
    article.append(details);
  }
}

function numberedPart(label, content, path) {
  const body = rich(content, path);
  // A label outside the paragraph creates an anonymous line of its own.
  // Avoid pulling a label into an unrelated table cell or later paragraph.
  const first = body.firstChild;
  const target = first?.nodeName === 'P' ? first : body;
  target.prepend(label + ' ');
  return body;
}

function renderQuestion(question) {
  const path = 'questions/' + encodeURIComponent(question.id);
  const display = window.questionDisplay.createQuestionDisplay(question);
  const article = el('article');
  if (question.subject) article.append(el('h2', '', question.subject));
  appendLecturePlacements(article, question.lecturePlacements);
  article.append(rich(display.stem, path));
  if (display.options.length) {
    const options = el('div', 'options ' + window.questionDisplay.classifyOptionLength(display.options));
    for (const option of display.options) {
      const row = el('div');
      row.append(el('span', '', option.label + '.'), rich(option.content, path));
      options.append(row);
    }
    article.append(options);
  }
  for (const part of display.subQuestions) {
    article.append(numberedPart(part.label, part.content, path));
  }
  const actions = el('div', 'actions');
  if (window.questionDisplay.hasQuestionAnswerContent(display)) {
    const solution = el('section', 'solution');
    solution.hidden = true;
    const answer = button('答案与解析', () => {
      if (!solution.hasChildNodes()) {
        if (display.answer) solution.append(el('h3', '', '答案'), rich(display.answer, path));
        for (const part of display.subQuestions) {
          if (part.answer) solution.append(numberedPart(part.label, part.answer, path));
        }
        if (display.explanation) solution.append(el('h3', '', '解析'), rich(display.explanation, path));
      }
      solution.hidden = !solution.hidden;
      answer.setAttribute('aria-expanded', String(!solution.hidden));
    });
    answer.setAttribute('aria-expanded', 'false');
    const chevron = el('span');
    chevron.dataset.icon = 'right';
    chevron.append(icon('right'));
    answer.append(chevron);
    actions.append(answer);
    article.append(actions, solution);
  }
  if (question.hasVideo) {
    const play = button('视频讲解', () => toggleVideo(article, play, path));
    play.prepend(icon('play'));
    play.setAttribute('aria-expanded', 'false');
    actions.append(play);
    if (!actions.parentNode) article.append(actions);
  }
  return article;
}

const filterKeys = ['year', 'grade', 'term', 'topic', 'kind', 'number'];
function optionLabel(key, value) {
  return key === 'number' ? '第' + value + '题' : value;
}

function renderFilters(choices = {}, selected = {}) {
  for (const key of filterKeys) {
    const control = $('filter-' + key);
    const value = selected[key] || '';
    const available = new Set(choices[key]);
    // Keep an unavailable selection removable when a new keyword yields no hits.
    if (value) available.add(value);
    const options = [new Option('不限', '')];
    for (const item of available) options.push(new Option(optionLabel(key, item), item));
    control.replaceChildren(...options);
    control.value = value;
    control.disabled = !available.size;
    control.classList.toggle('active', !!value);
    control.title = value ? optionLabel(key, value) : '';
  }
  $('filter-message').hidden = true;
  $('filter-message').textContent = '';
}

function searchCurrent() {
  const criteria = {};
  const query = $('query').value.trim();
  if (query) criteria.q = query;
  for (const key of filterKeys) {
    const control = $('filter-' + key);
    if (control.value) criteria[key] = control.value;
    control.classList.toggle('active', !!control.value);
    control.title = control.value ? optionLabel(key, control.value) : '';
  }
  findQuestions(criteria, 1);
}

async function findQuestions(criteria, page) {
  if (page === 1) {
    resetQuestions();
    searchRequest = new AbortController();
  }
  const { signal } = searchRequest;
  const initial = !Object.keys(criteria).length;
  $('filter-message').hidden = true;
  $('feedback').textContent = initial ? '正在加载筛选条件…' : '正在搜索…';
  $('more').hidden = true;
  try {
    const params = new URLSearchParams({ ...criteria, page });
    if (page === 1) params.set('filters', '1');
    const result = await api(initial ? 'question-filters' : 'questions?' + params, 'GET', null, signal);
    if (signal.aborted) return;
    if (page === 1) renderFilters(result.filters, criteria);
    if (initial) {
      $('feedback').textContent = '';
      if (filterKeys.every(key => $('filter-' + key).disabled)) {
        $('filter-message').textContent = '暂无可筛选的讲义，可直接搜索题干。';
        $('filter-message').hidden = false;
      }
      return;
    }
    const articles = result.questions.map(renderQuestion);
    $('results').append(...articles);
    $('feedback').textContent = $('results').childElementCount ? '' : '没有找到相关试题，请减少筛选条件或更换关键词。';
    $('more').hidden = !result.hasMore;
    $('more').onclick = () => findQuestions(criteria, page + 1);
  } catch (error) {
    if (!signal.aborted) {
      $('feedback').textContent = error.message;
      $('more').hidden = page === 1;
    }
  }
}
$('search').onsubmit = event => {
  event.preventDefault();
  searchCurrent();
};
for (const key of filterKeys) $('filter-' + key).onchange = searchCurrent;
$('query').oninput = () => {
  if (!$('query').value.trim()) searchCurrent();
};
$('reset-filters').onclick = () => {
  $('query').value = '';
  renderFilters();
  findQuestions({}, 1);
  $('query').focus();
};
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});
window.addEventListener('pagehide', resetSession);
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !user) return;
  const { signal } = session;
  try {
    const result = await api('me');
    if (!signal.aborted && (result.user.login !== user.login || result.user.mustChange !== user.mustChange)) {
      signedOut('登录状态已改变，请重新登录。');
    }
  } catch { /* A 401 already clears the session. A temporary outage can recover. */ }
});
api('me').then(result => activate(result.user)).catch(() => signedOut());
