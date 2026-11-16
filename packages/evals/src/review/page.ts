import type { ReviewStrings } from './strings.js';

// HTML of the local review and label pages. The client code builds the DOM with textContent (never innerHTML on data)
// and talks to the JSON endpoints of server.ts. No framework, no build step: a founder tool on localhost.

const STYLE = `
:root { color-scheme: light dark; --line: #8884; --muted: #888; --accent: #4f46e5; }
* { box-sizing: border-box; }
body { font: 14px/1.45 system-ui, sans-serif; margin: 0 auto; max-width: 1500px; padding: 16px 24px 80px; }
header { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; }
h1 { font-size: 20px; margin: 8px 0; } h2 { font-size: 17px; margin: 28px 0 4px; } h3 { margin: 4px 0; font-size: 15px; }
h4 { margin: 14px 0 4px; font-size: 13px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
section.case { border-top: 2px solid var(--line); padding-top: 8px; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }
.side { min-width: 0; }
.muted { color: var(--muted); }
video, img { max-width: 100%; border: 1px solid var(--line); border-radius: 4px; }
.grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; }
.strip { display: flex; gap: 6px; overflow-x: auto; } .strip img { height: 220px; max-width: none; }
figure { margin: 0; } figcaption { font-size: 12px; color: var(--muted); }
pre { white-space: pre-wrap; margin: 2px 0 10px; font: 13px/1.45 system-ui, sans-serif; }
.text .label { font-size: 12px; color: var(--muted); }
.choice { position: sticky; bottom: 0; background: Canvas; border: 1px solid var(--line); border-radius: 6px; padding: 10px; margin-top: 12px; display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
button { font: inherit; padding: 4px 12px; border-radius: 4px; border: 1px solid var(--line); background: ButtonFace; cursor: pointer; }
button.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
button.on { outline: 2px solid var(--accent); }
.status { color: #16a34a; }
textarea { width: 100%; min-height: 70px; font: inherit; }
input[type=number] { width: 90px; }
.frame { position: relative; display: inline-block; cursor: crosshair; user-select: none; }
.frame img { display: block; max-width: 720px; }
.box { position: absolute; border: 2px solid #f43f5e; background: #f43f5e22; pointer-events: none; }
.box.saved { border-color: #22c55e; background: #22c55e22; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 4px 0; }
table { border-collapse: collapse; width: 100%; } td, th { border-bottom: 1px solid var(--line); padding: 4px 6px; text-align: left; vertical-align: top; }
`;

const CLIENT_COMMON = `
const S = JSON.parse(document.getElementById('strings').textContent);
function el(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'value') node.value = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === undefined || kid === null || kid === false) continue;
    node.append(kid instanceof Node ? kid : String(kid));
  }
  return node;
}
async function post(path, body) {
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}
function kitView(title, v) {
  if (!v.present) return el('div', { class: 'side' }, el('h3', {}, title), el('p', { class: 'muted' }, S.missing));
  return el('div', { class: 'side' },
    el('h3', {}, title),
    v.claim ? el('p', {}, el('b', {}, S.claim + ': '), v.claim) : null,
    v.cta ? el('p', {}, el('b', {}, S.cta + ': '), v.cta) : null,
    v.videos.length ? [el('h4', {}, S.videos), v.videos.map((x) => el('figure', {}, el('video', { src: x.url, controls: true, preload: 'metadata' }), el('figcaption', {}, x.label)))] : null,
    v.stills.length ? [el('h4', {}, S.stills), el('div', { class: 'grid' }, v.stills.map((x) => el('figure', {}, el('img', { src: x.url, loading: 'lazy' }), el('figcaption', {}, x.label))))] : null,
    v.carousel.length ? [el('h4', {}, S.carousel), el('div', { class: 'strip' }, v.carousel.map((url) => el('img', { src: url, loading: 'lazy' })))] : null,
    v.gif ? [el('h4', {}, S.gif), el('img', { src: v.gif, loading: 'lazy' })] : null,
    v.texts.length ? [el('h4', {}, S.copy), v.texts.map((t) => el('div', { class: 'text' }, el('div', { class: 'label' }, t.label), el('pre', {}, t.text)))] : null,
    v.angles.length ? [el('h4', {}, S.angles), v.angles.map((a) => el('div', { class: 'text' }, el('b', {}, a.claim), el('pre', {}, a.hook), el('div', { class: 'label' }, S.evidence), el('ul', {}, a.evidence.map((e) => el('li', {}, e)))))] : null,
  );
}
`;

const CLIENT_REVIEW = `
const REASONS = [['visuals', S.reasonVisuals], ['claim', S.reasonClaim], ['pacing', S.reasonPacing], ['copy', S.reasonCopy], ['brand', S.reasonBrand], ['other', S.reasonOther]];
function summary(data) {
  const box = document.getElementById('summary');
  box.textContent = data.summary.reviewed + '/' + data.summary.total + ' ' + S.reviewed + (data.summary.winRate === undefined ? '' : ' · ' + S.winRate + ': ' + Math.round(data.summary.winRate * 100) + '%');
}
function render(data) {
  summary(data);
  const root = document.getElementById('cases');
  root.replaceChildren(...data.cases.map((c) => {
    let pick = c.pick;
    const picks = [['left', S.leftBetter], ['right', S.rightBetter], ['tie', S.tie]].map(([value, label]) => {
      const button = el('button', { onclick: () => { pick = value; picks.forEach((b) => b.classList.toggle('on', b === button)); } }, label);
      if (value === pick) button.classList.add('on');
      return button;
    });
    const reasons = REASONS.map(([value, label]) => el('label', {}, el('input', { type: 'checkbox', value, checked: (c.reasons || []).includes(value) }), ' ' + label));
    const note = el('input', { type: 'text', placeholder: S.note, value: c.note2 || '', size: 40 });
    const status = el('span', { class: 'status' }, c.pick ? S.saved : '');
    const save = el('button', { class: 'primary', onclick: async () => {
      if (!pick) return;
      const chosen = reasons.map((label) => label.querySelector('input')).filter((input) => input.checked).map((input) => input.value);
      const next = await post('/api/review', { caseId: c.caseId, pick, reasons: chosen, note: note.value });
      summary(next);
      status.textContent = S.saved;
    } }, S.save);
    return el('section', { class: 'case' },
      el('h2', {}, c.caseId), el('p', { class: 'muted' }, c.note),
      el('div', { class: 'pair' }, kitView(S.left, c.left), kitView(S.right, c.right)),
      el('div', { class: 'choice' }, picks, el('span', { class: 'muted' }, S.reasons), reasons, note, save, status));
  }));
}
fetch('/api/review').then((r) => r.json()).then(render);
`;

const CLIENT_LABEL = `
const lines = (text) => text.split('\\n').map((line) => line.trim()).filter((line) => line !== '');
const round4 = (value) => Math.round(value * 10000) / 10000;
function boxEditor(c, state) {
  if (!c.recording) return el('p', { class: 'muted' }, S.noRecording);
  const video = el('video', { src: c.recording, controls: true, preload: 'metadata', style: 'max-width:480px' });
  const at = el('input', { type: 'number', min: 0, step: 100, value: 0 });
  const img = el('img', { src: '/frame/' + encodeURIComponent(c.caseId) + '?ms=0', draggable: 'false' });
  const frame = el('div', { class: 'frame' }, img);
  const drawn = el('div', { class: 'box', style: 'display:none' });
  frame.append(drawn);
  let start = null;
  const point = (event) => { const r = img.getBoundingClientRect(); return [Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (event.clientY - r.top) / r.height))]; };
  frame.addEventListener('mousedown', (event) => { start = point(event); event.preventDefault(); });
  window.addEventListener('mouseup', () => { start = null; });
  frame.addEventListener('mousemove', (event) => {
    if (!start) return;
    const [x, y] = point(event);
    state.box = [round4(Math.min(start[0], x)), round4(Math.min(start[1], y)), round4(Math.abs(x - start[0])), round4(Math.abs(y - start[1]))];
    drawn.style.display = 'block';
    drawn.style.left = state.box[0] * 100 + '%'; drawn.style.top = state.box[1] * 100 + '%';
    drawn.style.width = state.box[2] * 100 + '%'; drawn.style.height = state.box[3] * 100 + '%';
  });
  const show = () => { img.src = '/frame/' + encodeURIComponent(c.caseId) + '?ms=' + Math.round(Number(at.value) || 0); };
  at.addEventListener('change', show);
  const useTime = el('button', { onclick: () => { at.value = Math.round(video.currentTime * 1000); show(); } }, S.useCurrentTime);
  const startMs = el('input', { type: 'number', min: 0, step: 100, placeholder: S.start });
  const endMs = el('input', { type: 'number', min: 0, step: 100, placeholder: S.end });
  const momentNote = el('input', { type: 'text', placeholder: S.noteLabel, size: 30 });
  const list = el('div');
  const redraw = () => list.replaceChildren(
    el('h4', {}, S.keyMoments),
    state.labels.keyMoments.map((m, i) => el('div', { class: 'row' }, m.startMs + '–' + m.endMs + ' ms · [' + m.box.join(', ') + '] · ' + m.note, el('button', { onclick: () => { state.labels.keyMoments.splice(i, 1); redraw(); } }, S.remove))),
    el('h4', {}, S.piiBoxes),
    state.labels.piiBoxes.map((m, i) => el('div', { class: 'row' }, m.startMs + '–' + m.endMs + ' ms · [' + m.box.join(', ') + ']', el('button', { onclick: () => { state.labels.piiBoxes.splice(i, 1); redraw(); } }, S.remove))));
  redraw();
  const range = () => ({ startMs: Number(startMs.value) || 0, endMs: Number(endMs.value) || Number(startMs.value) || 0 });
  const addMoment = el('button', { onclick: () => { if (!state.box || state.labels.keyMoments.length >= 3) return; state.labels.keyMoments.push({ ...range(), box: state.box, note: momentNote.value }); redraw(); } }, S.addKeyMoment);
  const addPii = el('button', { onclick: () => { if (!state.box) return; state.labels.piiBoxes.push({ ...range(), box: state.box }); redraw(); } }, S.addPii);
  return el('div', {},
    el('h4', {}, S.recording), video,
    el('div', { class: 'row' }, S.frameAt, at, 'ms', useTime, el('span', { class: 'muted' }, S.drawHint)),
    frame,
    el('div', { class: 'row' }, S.start, startMs, S.end, endMs, momentNote, addMoment, addPii),
    list);
}
function render(data) {
  document.getElementById('cases').replaceChildren(...data.cases.map((c) => {
    const state = { labels: JSON.parse(JSON.stringify(c.labels)), box: null };
    const facts = el('textarea', {}, c.labels.facts.join('\\n'));
    const good = el('textarea', {}, c.labels.claimsAcceptable.join('\\n'));
    const bad = el('textarea', {}, c.labels.claimsUnacceptable.join('\\n'));
    const labelStatus = el('span', { class: 'status' });
    const saveLabels = el('button', { class: 'primary', onclick: async () => {
      const labels = { ...state.labels, facts: lines(facts.value), claimsAcceptable: lines(good.value), claimsUnacceptable: lines(bad.value) };
      try { await post('/api/labels', { caseId: c.caseId, labels }); labelStatus.textContent = S.saved; } catch (error) { labelStatus.textContent = String(error); }
    } }, S.saveLabels);
    let overall = c.verdict ? c.verdict.overall : null;
    const overallButtons = [['publishable', S.publishable], ['minor_edits', S.minorEdits], ['unusable', S.unusable]].map(([value, label]) => {
      const button = el('button', { onclick: () => { overall = value; overallButtons.forEach((b) => b.classList.toggle('on', b === button)); } }, label);
      if (value === overall) button.classList.add('on');
      return button;
    });
    const problems = el('textarea', {}, c.verdict ? c.verdict.problems.join('\\n') : '');
    const verdictStatus = el('span', { class: 'status' }, c.verdict ? S.saved : '');
    const saveVerdict = el('button', { class: 'primary', onclick: async () => {
      if (!overall) return;
      await post('/api/verdict', { caseId: c.caseId, overall, problems: lines(problems.value) });
      verdictStatus.textContent = S.saved;
    } }, S.saveVerdict);
    const judges = c.judges.filter((j) => j.verdict !== 'n/a');
    const judgeRows = judges.map((j) => {
      const status = el('span', { class: 'status' }, j.agree === undefined ? '' : (j.agree ? S.agree : S.disagree));
      const answer = (agree) => async () => { await post('/api/calibration', { caseId: c.caseId, criterion: j.criterion, item: j.item, agree }); status.textContent = agree ? S.agree : S.disagree; };
      return el('tr', {}, el('td', {}, j.criterion), el('td', {}, j.item), el('td', {}, S.judgeSays + ': ' + j.verdict), el('td', {}, j.reason),
        el('td', {}, el('button', { onclick: answer(true) }, S.agree), ' ', el('button', { onclick: answer(false) }, S.disagree), ' ', status));
    });
    return el('section', { class: 'case' },
      el('h2', {}, c.caseId), el('p', { class: 'muted' }, c.note + ' · ' + c.tags.join(', ')),
      el('pre', {}, c.updateText),
      el('div', { class: 'pair' },
        el('div', {}, boxEditor(c, state),
          el('h4', {}, S.facts), facts, el('h4', {}, S.claimsAcceptable), good, el('h4', {}, S.claimsUnacceptable), bad,
          el('div', { class: 'row' }, saveLabels, labelStatus)),
        el('div', {}, kitView(data.run, c.kit),
          el('h4', {}, S.overall), el('div', { class: 'row' }, overallButtons),
          el('h4', {}, S.problems), problems, el('div', { class: 'row' }, saveVerdict, verdictStatus))),
      el('h4', {}, S.judges),
      judgeRows.length === 0 ? el('p', { class: 'muted' }, S.noJudges) : el('table', {}, judgeRows));
  }));
}
fetch('/api/label').then((r) => r.json()).then(render);
`;

/** JSON inside a script tag: `<` escaped so text can never close the tag. */
const embed = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c');

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => `&#${String(char.charCodeAt(0))};`);

function page(
  strings: ReviewStrings,
  lang: string,
  title: string,
  intro: string,
  client: string,
  extra = '',
): string {
  const other = lang === 'zh-TW' ? 'en' : 'zh-TW';
  return `<!doctype html>
<html lang="${lang}">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body>
<header><h1>${escapeHtml(title)}</h1><span>${extra}<a href="?lang=${other}">${escapeHtml(strings.language)}</a></span></header>
<p class="muted">${escapeHtml(intro)}</p>
<main id="cases"></main>
<script type="application/json" id="strings">${embed(strings)}</script>
<script>${CLIENT_COMMON}${client}</script>
</body>
</html>
`;
}

export const reviewPage = (strings: ReviewStrings, lang: string, runs: readonly string[]): string =>
  page(
    strings,
    lang,
    `${strings.reviewTitle} · ${String(runs.length)} runs`,
    strings.reviewIntro,
    CLIENT_REVIEW,
    '<span id="summary" class="muted"></span> · ',
  );

export const labelPage = (strings: ReviewStrings, lang: string, run: string): string =>
  page(strings, lang, `${strings.labelTitle} · ${run}`, strings.labelIntro, CLIENT_LABEL);
