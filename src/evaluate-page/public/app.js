// 評価用のページ。埋め込みの中身は読まない。検索欄には、自動で値を入れない。
// 利用者の入力とサーバーの値は textContent で出し、HTML として解釈させない。

/** 開き直したことが分かるように、ページを開くたびに変える */
const VIEW_ID = newId();
const EMBED_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESTAURANTS = 20;
const PROVIDER_NAMES = { INSTAGRAM: 'Instagram', X: 'X' };

const main = document.getElementById('main');
let evaluator;
/** 画面を変えるたびに中止し、前の画面の処理が今の画面に影響しないようにする */
let screen = new window.AbortController();
/** まだサーバーに届いていない、埋め込みの結果 */
let unsent = [];

// ---- 共通の部品 ----

/** crypto.randomUUID は、https か localhost でしか使えない */
function newId() {
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name in element) element[name] = value;
    else element.setAttribute(name, value);
  }
  element.append(...children);
  return element;
}

function show(title, ...children) {
  screen.abort();
  screen = new window.AbortController();
  const heading = h('h1', { tabIndex: -1 }, title);
  main.replaceChildren(heading, ...children);
  window.scrollTo(0, 0);
  heading.focus({ preventScroll: true });
}

const errorBox = () => h('p', { className: 'error', role: 'alert' });

class RequestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function call(path, body) {
  let response;
  try {
    response = await fetch(`/api/${path}`, {
      ...(body && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ evaluator, ...body }),
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 204) return undefined;
    const result = await response.json();
    if (response.ok) return result;
    if (response.status < 500) throw new RequestError(result.message, response.status);
  } catch (error) {
    if (error instanceof RequestError) throw error;
  }
  throw new RequestError('通信に失敗しました。入力はそのまま残っています。もう一度押してください。');
}

/** ボタンを押せなくしてから実行し、失敗したら入力を残したまま理由を出す */
async function submit(buttons, error, run) {
  if (buttons.some((button) => button.disabled)) return;
  for (const button of buttons) button.disabled = true;
  error.textContent = '';
  try {
    await run();
  } catch (failure) {
    if (!(failure instanceof RequestError)) throw failure;
    error.textContent = failure.message;
    error.scrollIntoView({ block: 'nearest' });
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

function choices(name, legend, options) {
  return h(
    'fieldset',
    {},
    h('legend', {}, legend),
    ...options.map(([value, label]) =>
      h('label', { className: 'choice' }, h('input', { type: 'radio', name, value, required: true }), label),
    ),
  );
}

const chosen = (form, name) => form.elements[name].value;

// ---- 始める前 ----

async function showStart() {
  const error = errorBox();
  const numbers = h('div', { className: 'numbers' });
  const retry = h('button', { type: 'button', hidden: true }, 'もう一度読み込む');
  const load = () =>
    submit([retry], error, async () => {
      retry.hidden = false;
      const { evaluators } = await call('evaluators');
      retry.hidden = true;
      numbers.replaceChildren(
        ...evaluators.map((number) =>
          h('button', { type: 'button', onclick: () => showConsent(number), ariaLabel: `担当者 ${number}` }, String(number)),
        ),
      );
    });
  retry.onclick = load;
  show('担当者の番号を選んでください', h('p', {}, '依頼した人から伝えられた番号です。'), numbers, error, retry);
  await load();
}

function showConsent(number) {
  const error = errorBox();
  const agree = h('button', { type: 'button', className: 'primary' }, '同意して始める');
  agree.onclick = () =>
    submit([agree], error, async () => {
      evaluator = number;
      showStep(await call('consent', {}), true);
    });
  show(
    '始める前に',
    h('p', {}, 'Instagram と X の投稿を見て、紹介されているお店を探して保存してもらいます。お店が見つかるかと、かかる手間を調べるためです。'),
    h('h2', {}, '記録すること'),
    h(
      'ul',
      {},
      h('li', {}, `担当者の番号（${number}）`),
      h('li', {}, '投稿が表示されたか、かかった時間、ページを開き直したか'),
      h('li', {}, '検索した言葉、検索の結果、選んだお店、入力した店名'),
      h('li', {}, '質問への答え'),
    ),
    h('p', {}, '名前、IP アドレス、投稿の内容は記録しません。入力欄に、名前などの個人情報を書かないでください。'),
    h('h2', {}, 'Instagram と X に送られる情報'),
    h(
      'p',
      {},
      '投稿を表示すると、あなたのブラウザから Instagram（Meta）と X に、IP アドレスや閲覧の情報が送られます。ログインしていると、アカウントと結び付くことがあります。同意するまでは、何も送りません。',
    ),
    h('p', {}, '同意しない場合は、このページを閉じてください。途中でやめても構いません。'),
    error,
    h(
      'div',
      { className: 'actions' },
      agree,
      h('button', { type: 'button', onclick: showStart }, '同意しない（番号の選択に戻る）'),
    ),
  );
}

// ---- 進み方 ----

/** サーバーが決めた、次にすることを表示する。pause なら、投稿を出す前に 1 画面はさむ */
function showStep(step, pause = false) {
  if (step.kind === 'case') return pause ? showReady(step) : showCase(step);
  if (step.kind === 'question') return showQuestion(step);
  return step.kind === 'final' ? showFinal() : showDone();
}

const progressOf = ({ case: { practice }, position, total }) =>
  h('p', { className: 'progress' }, practice ? '練習' : `${position} / ${total} 件目`);

/** 時間を測り始める前に、区切りを付ける */
function showReady(step) {
  const { practice } = step.case;
  show(
    practice ? 'まず、練習を 1 件します' : `${step.position} 件目から始めます`,
    h('p', {}, practice ? '練習の結果は、集計に入れません。' : `練習は終わりです。担当は全部で ${step.total} 件です。`),
    h(
      'ul',
      {},
      h('li', {}, '投稿を見て、紹介されているお店の名前で検索し、合うお店を選びます。'),
      h('li', {}, '何軒も紹介されていたら、分かるだけ選びます。'),
      h('li', {}, '検索で見つからなければ、店名を入力して保存します。'),
      h('li', {}, 'お店が分からなければ、とばして構いません。'),
    ),
    h('p', {}, '途中でページを閉じても、同じ番号を選べば続きから始められます。'),
    h('button', { type: 'button', className: 'primary', onclick: () => showCase(step) }, practice ? '練習を始める' : '始める'),
  );
}

// ---- 投稿を見て、お店を保存する ----

function showCase(step) {
  const { caseId, provider, postUrl } = step.case;
  const error = errorBox();
  const embed = h('div', { className: 'embed' });
  const searchError = errorBox();
  const results = h('div', { ariaLive: 'polite' });
  const query = h('input', { type: 'text', id: 'query', maxLength: 100, autocomplete: 'off', enterKeyHint: 'search' });
  const searchButton = h('button', { type: 'submit' }, '検索');
  const manual = h('input', { type: 'text', id: 'manual', maxLength: 100, autocomplete: 'off' });
  const selectedList = h('ul', { className: 'list' });
  const saveButton = h('button', { type: 'button', className: 'primary' });
  const skipButton = h('button', { type: 'button' }, '分からないのでとばす');
  const skipConfirm = h('div', { hidden: true });
  const skipYes = h('button', { type: 'button' }, 'とばす');
  const skipNo = h('button', { type: 'button' }, 'お店を探すのに戻る');

  /** 選んだ店舗。{ overtureId, name } か、手入力の { name } */
  let selected = [];
  let failedSearch;

  show(
    '紹介されているお店を探す',
    progressOf(step),
    embed,
    h('h2', {}, 'お店を検索'),
    h(
      'form',
      {
        onsubmit: (event) => {
          event.preventDefault();
          void search();
        },
      },
      h('label', { className: 'field', htmlFor: 'query' }, '店名'),
      h('div', { className: 'row' }, query, searchButton),
    ),
    h('p', { className: 'muted' }, '店名の一部でも探せます。空白で区切ると、すべての言葉を含むお店を探します。'),
    searchError,
    results,
    h('h2', {}, '見つからないとき'),
    h(
      'form',
      {
        onsubmit: (event) => {
          event.preventDefault();
          addManual();
        },
      },
      h('label', { className: 'field', htmlFor: 'manual' }, '店名を入力して追加'),
      h('div', { className: 'row' }, manual, h('button', { type: 'submit' }, '追加')),
    ),
    h('h2', {}, '保存するお店'),
    selectedList,
    error,
    h('div', { className: 'actions' }, saveButton, skipButton, skipConfirm),
  );
  const timer = startTimer(screen.signal);
  const target = { caseId, viewId: VIEW_ID };
  void showEmbed(embed, { caseId, provider, postUrl }, timer, screen.signal);
  renderSelected();

  async function search() {
    const text = query.value.trim();
    if (!text) {
      searchError.textContent = '店名を入力してください。';
      return;
    }
    await submit([searchButton], searchError, async () => {
      // 失敗した検索をやり直すときは同じ番号を送り、応答だけが失われていても 1 回と数える
      const opId = failedSearch?.text === text ? failedSearch.opId : newId();
      failedSearch = { text, opId };
      const { places } = await callForCase('search', { ...target, opId, query: text });
      failedSearch = undefined;
      renderResults(places);
    });
  }

  function renderResults(places) {
    if (places.length === 0) {
      results.replaceChildren(h('p', {}, '見つかりませんでした。言葉を短くするか、下に店名を入力してください。'));
      return;
    }
    const items = places.map((place) => {
      const button = h(
        'button',
        { type: 'button', className: 'place' },
        h('strong', {}, place.name),
        h('span', { className: 'muted' }, place.address ?? '住所の情報なし'),
      );
      button.dataset.id = place.id;
      button.onclick = () => {
        if (selected.some((item) => item.overtureId === place.id)) remove((item) => item.overtureId === place.id);
        else add({ overtureId: place.id, name: place.name });
      };
      return h('li', {}, button);
    });
    results.replaceChildren(
      h('p', { className: 'muted' }, `${places.length} 件。合うお店を押して選んでください。`),
      h('ul', { className: 'list' }, ...items),
    );
    renderSelected();
  }

  function addManual() {
    const name = manual.value.trim();
    if (name && add({ name })) manual.value = '';
  }

  function add(item) {
    error.textContent = '';
    if (selected.length >= MAX_RESTAURANTS) {
      error.textContent = `保存できるのは ${MAX_RESTAURANTS} 軒までです。`;
      return false;
    }
    selected = [...selected, item];
    renderSelected();
    return true;
  }

  function remove(matches) {
    selected = selected.filter((item) => !matches(item));
    renderSelected();
  }

  function renderSelected() {
    for (const button of results.querySelectorAll('.place')) {
      button.ariaPressed = String(selected.some((item) => item.overtureId === button.dataset.id));
    }
    selectedList.replaceChildren(
      ...(selected.length > 0
        ? selected.map((item) =>
            h(
              'li',
              { className: 'selected' },
              h('span', {}, item.name),
              h('button', { type: 'button', ariaLabel: `${item.name} を外す`, onclick: () => remove((other) => other === item) }, '外す'),
            ),
          )
        : [h('li', { className: 'muted' }, 'まだ選んでいません')]),
    );
    saveButton.textContent = selected.length > 0 ? `${selected.length} 軒を保存する` : '保存する';
  }

  const actions = [saveButton, skipButton, skipYes];

  saveButton.onclick = () => {
    if (manual.value.trim()) {
      error.textContent = '入力した店名が、まだ追加されていません。「追加」を押すか、入力を消してください。';
      return;
    }
    if (selected.length === 0) {
      error.textContent = 'お店を選ぶか、店名を入力して追加してください。';
      return;
    }
    const restaurants = selected.map(({ overtureId, name }) =>
      overtureId ? { type: 'overture', overtureId } : { type: 'manual', name },
    );
    void submit(actions, error, async () => {
      showStep(await callForCase('save', { ...target, restaurants, timing: timer.read() }));
    });
  };

  skipConfirm.append(h('p', {}, 'このお店は保存せずに、次へ進みますか？ 後から戻ることはできません。'), skipYes, skipNo);
  const askSkip = (asking) => {
    skipConfirm.hidden = !asking;
    skipButton.hidden = asking;
    saveButton.hidden = asking;
  };
  skipButton.onclick = () => askSkip(true);
  skipNo.onclick = () => askSkip(false);
  skipYes.onclick = () =>
    submit(actions, error, async () => showStep(await callForCase('skip', { ...target, timing: timer.read() })));
}

/** 別のタブなどで先に終えていたら、今の続きに合わせる */
async function callForCase(path, body) {
  await sendUnsent();
  try {
    return await call(path, body);
  } catch (error) {
    if (error.status !== 409) throw error;
    showStep(await call('state', {}), true);
    throw error;
  }
}

/** 投稿の表示（または、表示できないと分かった時点）からの時間と、そのうちページが隠れていた時間を測る */
function startTimer(signal) {
  let startedAt;
  let hiddenAt;
  let hiddenMs = 0;
  document.addEventListener(
    'visibilitychange',
    () => {
      if (startedAt === undefined) return;
      const now = performance.now();
      if (document.hidden) hiddenAt = now;
      else if (hiddenAt !== undefined) {
        hiddenMs += now - hiddenAt;
        hiddenAt = undefined;
      }
    },
    { signal },
  );
  return {
    start() {
      if (startedAt !== undefined) return;
      startedAt = performance.now();
      if (document.hidden) hiddenAt = startedAt;
    },
    read() {
      if (startedAt === undefined) return null;
      const now = performance.now();
      const elapsedMs = Math.round(now - startedAt);
      return {
        elapsedMs,
        hiddenMs: Math.min(elapsedMs, Math.round(hiddenMs + (hiddenAt === undefined ? 0 : now - hiddenAt))),
      };
    },
  };
}

// ---- 埋め込み ----

class EmbedFailure extends Error {}

async function showEmbed(area, post, timer, signal) {
  const name = PROVIDER_NAMES[post.provider];
  const status = h('p', { className: 'muted', role: 'status' }, '投稿を読み込んでいます…');
  const frame = h('div', { className: 'frame' });
  const open = h('a', { className: 'button', href: post.postUrl, target: '_blank', rel: 'noopener noreferrer' }, `${name} で開く`);
  area.replaceChildren(status, frame, open);

  const startedAt = performance.now();
  let reason = null;
  try {
    await (post.provider === 'X' ? renderPost(post, frame) : renderInstagram(post, frame));
  } catch (error) {
    if (!(error instanceof EmbedFailure)) throw error;
    reason = error.message;
  }
  if (signal.aborted) return;
  timer.start();

  const result = { caseId: post.caseId, viewId: VIEW_ID, opId: newId(), shown: reason === null, reason };
  unsent.push({ ...result, elapsedMs: Math.round(performance.now() - startedAt) });
  // 送れなければ、次の操作の前にもう一度送る
  sendUnsent().catch(() => {});

  if (reason === null) {
    // 埋め込みの中身は読めないので、見えているかは本人に任せる
    status.textContent = `投稿が見えないときや、続きを読みたいときは、下の「${name} で開く」を使ってください。`;
    return;
  }
  status.textContent = `投稿を表示できませんでした。「${name} で開く」から見て、お店を探してください。`;
  // 投稿がないと分かっているときは、読み込み直しても変わらない
  if (reason === 'NOT_EMBEDDABLE' || reason === 'NOT_RENDERED') return;
  area.append(h('button', { type: 'button', onclick: () => void showEmbed(area, post, timer, signal) }, '再読み込み'));
}

async function sendUnsent() {
  while (unsent.length > 0) {
    const [first] = unsent;
    try {
      await call('embed-result', first);
    } catch (error) {
      // 受け付けられない記録で、保存まで止めない
      if (error.status === undefined) throw error;
    }
    unsent = unsent.filter((item) => item !== first);
  }
}

/** 応答の HTML をそのまま入れ、公式のスクリプトに表示させる */
async function renderInstagram({ caseId }, frame) {
  let embed;
  try {
    embed = await call('open', { caseId, viewId: VIEW_ID });
  } catch {
    throw new EmbedFailure('REQUEST_FAILED');
  }
  if (embed.reason !== null) throw new EmbedFailure(embed.reason);

  await withinLimit(async () => {
    await loadScript('https://platform.instagram.com/en_US/embeds.js', () => window.instgrm);
    // スクリプトは、投稿の枠から応答が届くと、枠にこのクラスを付ける。枠の中は見ない
    const rendered = new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        if (!frame.querySelector('iframe.instagram-media-rendered')) return;
        observer.disconnect();
        resolve();
      });
      observer.observe(frame, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    });
    frame.innerHTML = embed.html;
    window.instgrm.Embeds.process();
    await rendered;
  });
}

async function renderPost({ caseId, postUrl }, frame) {
  // 開いたことの記録だけなので、失敗しても表示は続ける
  call('open', { caseId, viewId: VIEW_ID }).catch(() => {});
  // 数値にすると桁が失われるので、文字列のまま渡す
  const id = postUrl.split('/').at(-1);
  await withinLimit(async () => {
    await loadScript('https://platform.x.com/widgets.js', () => window.twttr?.ready);
    const { widgets } = await new Promise((resolve) => window.twttr.ready(resolve));
    const element = await widgets.createTweet(id, frame, { dnt: true, lang: 'ja' });
    if (!element) throw new EmbedFailure('NOT_RENDERED');
  });
}

async function withinLimit(run) {
  let timeout;
  const limit = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new EmbedFailure('TIMEOUT')), EMBED_TIMEOUT_MS);
  });
  try {
    await Promise.race([run(), limit]);
  } finally {
    clearTimeout(timeout);
  }
}

const scripts = new Map();

/** 公式のスクリプトを 1 回だけ読み込む。読み込めなかったときだけ、次に呼ばれたときに読み込み直す */
function loadScript(src, ready) {
  if (!scripts.has(src)) {
    const loading = new Promise((resolve, reject) => {
      const script = h('script', { src, async: true });
      const fail = () => {
        script.remove();
        scripts.delete(src);
        reject(new EmbedFailure('SCRIPT_UNAVAILABLE'));
      };
      script.onload = () => (ready() ? resolve() : fail());
      script.onerror = fail;
      document.head.append(script);
    });
    scripts.set(src, loading);
  }
  return scripts.get(src);
}

// ---- 質問 ----

function showQuestion(step) {
  const { caseId, provider, practice } = step.case;
  const name = PROVIDER_NAMES[provider];
  const error = errorBox();
  const button = h('button', { type: 'submit', className: 'primary' }, '答えて次へ');
  const form = h(
    'form',
    {
      onsubmit: (event) => {
        event.preventDefault();
        void submit([button], error, async () => {
          const answer = { caseId, nameFoundIn: chosen(form, 'nameFoundIn'), postSeen: chosen(form, 'postSeen') === 'yes' };
          showStep(await callForCase('answer', answer), practice);
        });
      },
    },
    choices('nameFoundIn', '店名はどこで分かりましたか', [
      ['TEXT', '投稿の本文'],
      ['MEDIA', '画像・動画'],
      ['OPENED', `${name} で開いて`],
      ['UNKNOWN', '分からなかった'],
    ]),
    choices('postSeen', 'このページの中に、投稿は見えていましたか', [
      ['yes', '見えていた'],
      ['no', '見えなかった'],
    ]),
    error,
    button,
  );
  const { saved } = step;
  show(
    saved === null ? 'とばしました' : `${saved.length} 軒を保存しました`,
    progressOf(step),
    // 練習では、検索結果から選んだ店舗の店名が分からない
    ...(saved?.every(({ name: restaurant }) => restaurant !== null)
      ? [h('ul', {}, ...saved.map(({ name: restaurant }) => h('li', {}, restaurant)))]
      : []),
    form,
  );
}

function showFinal() {
  const error = errorBox();
  const button = h('button', { type: 'submit', className: 'primary' }, '送る');
  const comment = h('textarea', { id: 'comment', rows: 4, maxLength: 500 });
  const form = h(
    'form',
    {
      onsubmit: (event) => {
        event.preventDefault();
        void submit([button], error, async () => {
          showStep(await call('final', { score: Number(chosen(form, 'score')), comment: comment.value }));
        });
      },
    },
    choices('score', 'この手間なら、お店を保存するのに使いますか', [
      ['5', '5：使う'],
      ['4', '4：たぶん使う'],
      ['3', '3：どちらとも言えない'],
      ['2', '2：たぶん使わない'],
      ['1', '1：使わない'],
    ]),
    h('label', { className: 'field', htmlFor: 'comment' }, '一言（書かなくても構いません）'),
    comment,
    h('p', { className: 'muted' }, '名前などの個人情報は書かないでください。'),
    error,
    button,
  );
  show('最後の質問です', form);
}

function showDone() {
  show('終わりです', h('p', {}, 'ありがとうございました。このページを閉じてください。'));
}

void showStart();
