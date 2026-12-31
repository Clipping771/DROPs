/* Interface language translations (L3) for DROPs renderer. */
'use strict';

const UI_STRINGS = {
  en: {
    sessions: 'Sessions',
    explorer: 'Explorer',
    scm: 'Source control',
    filterSessions: 'Filter sessions…',
    filterFiles: 'Filter files…',
    paletteHint: 'Search or run a command',
    askPlaceholder: 'Message DROPs…',
    hint: '@ mention files · / commands · Shift+Enter new line',
    busyHint: 'Enter sends · Ctrl+Enter queues · Alt+Enter steers',
    replyNow: 'Reply now', send: 'Send', queueMessage: 'Queue', steerMessage: 'Steer',
    plusBtnLabel: 'Add context or command',
    plusAttach: 'Attach file',
    plusMention: 'Mention file or folder',
    plusGit: 'Git changes',
    plusCommands: 'Commands',
    tabPlan: 'Overview',
    tabTasks: 'Tasks',
    tabChanges: 'Changes',
    tabMap: 'Map',
    tabProcesses: 'Processes',
    tabBrowser: 'Browser',
    tabUsage: 'Usage',
    modePlan: 'Plan',
    modeAsk: 'Ask',
    modeAutoEdit: 'Auto-edit',
    modeYolo: 'Full auto',
  },
  bn: {
    sessions: 'সেশনসমূহ',
    explorer: 'ফাইল এক্সপ্লোরার',
    scm: 'সোর্স কন্ট্রোল',
    filterSessions: 'সেশন খুঁজুন…',
    filterFiles: 'ফাইল খুঁজুন…',
    paletteHint: 'কমান্ড খুঁজুন বা চালান',
    askPlaceholder: 'DROPs-কে মেসেজ লিখুন…',
    hint: '@ ফাইল মেনশন · / কমান্ড · Shift+Enter নতুন লাইন',
    busyHint: 'Enter পাঠান · Ctrl+Enter পরে পাঠান · Alt+Enter দিকনির্দেশ দিন',
    replyNow: 'এখনই উত্তর', send: 'পাঠান', queueMessage: 'পরে পাঠান', steerMessage: 'দিকনির্দেশ দিন',
    plusBtnLabel: 'ফাইল, মেনশন বা কমান্ড যোগ করুন',
    plusAttach: 'ফাইল সংযুক্ত করুন',
    plusMention: 'ফাইল বা ফোল্ডার মেনশন করুন',
    plusGit: 'গিট পরিবর্তন',
    plusCommands: 'কমান্ডসমূহ',
    tabPlan: 'সারসংক্ষেপ',
    tabTasks: 'টাস্ক',
    tabChanges: 'পরিবর্তন',
    tabMap: 'কোড ম্যাপ',
    tabProcesses: 'প্রসেস',
    tabBrowser: 'ব্রাউজার',
    tabUsage: 'ব্যবহার',
    modePlan: 'প্ল্যান',
    modeAsk: 'জিজ্ঞাসা',
    modeAutoEdit: 'অটো-এডিট',
    modeYolo: 'ফুল অটো',
  },
};

const SETTINGS_I18N = {
  en: {
    settingsTitle: 'Settings',
    searchSettings: 'What do you want to change?',
    saveChanges: 'Save',
    undo: 'Undo',
    noSettingsMatch: 'Nothing here is called “{x}”. Try another word, such as key, cost or dark.',
    openProject: 'Open project folder',
    setNav_general: 'General',
    setNav_providers: 'Providers',
    setNav_models: 'Models and cost',
    setNav_agent: 'Agent',
    setNav_context: 'Memory',
    setNav_advanced: 'Advanced',
    setNav_tools: 'Tools',
    setNav_safety: 'Safety',
    setNav_appearance: 'Appearance',
    setNav_shortcuts: 'Shortcuts',
    setNav_privacy: 'Privacy',
    setNav_about: 'About',
    setGrp_basics: 'Basics',
    setGrp_ai: 'AI',
    setGrp_permissions: 'Permissions',
    setGrp_more: 'More',
  },
  bn: {
    settingsTitle: 'সেটিংস',
    searchSettings: 'কী বদলাতে চান?',
    saveChanges: 'সংরক্ষণ',
    undo: 'ফেরত নিন',
    noSettingsMatch: '“{x}” নামে কিছু পাওয়া যায়নি। অন্য শব্দে খুঁজুন, যেমন কী, খরচ বা অন্ধকার।',
    openProject: 'প্রজেক্ট ফোল্ডার খুলুন',
    setNav_general: 'সাধারণ',
    setNav_providers: 'প্রোভাইডার',
    setNav_models: 'মডেল ও খরচ',
    setNav_agent: 'এজেন্ট',
    setNav_context: 'মেমরি',
    setNav_advanced: 'অ্যাডভান্সড',
    setNav_tools: 'টুলস',
    setNav_safety: 'নিরাপত্তা',
    setNav_appearance: 'চেহারা',
    setNav_shortcuts: 'শর্টকাট',
    setNav_privacy: 'গোপনীয়তা',
    setNav_about: 'সম্পর্কে',
    setGrp_basics: 'মূল',
    setGrp_ai: 'AI',
    setGrp_permissions: 'অনুমতি',
    setGrp_more: 'আরও',
  },
};

// Column order is shared by the workspace chrome labels below.
const UI_LOCALES = ["hi", "ur", "ar", "es", "fr", "de", "pt", "zh", "ja", "id"];
const UI_LABELS = {
  busyHint: ['Enter भेजें · Ctrl+Enter कतार · Alt+Enter दिशा दें', 'Enter بھیجیں · Ctrl+Enter قطار · Alt+Enter رہنمائی', 'Enter أرسل · Ctrl+Enter أضف إلى القائمة · Alt+Enter وجّه المهمة', 'Enter enviar · Ctrl+Enter encolar · Alt+Enter guiar', 'Entrée envoyer · Ctrl+Entrée mettre en file · Alt+Entrée orienter', 'Enter senden · Strg+Enter einreihen · Alt+Enter lenken', 'Enter enviar · Ctrl+Enter enfileirar · Alt+Enter orientar', 'Enter 发送 · Ctrl+Enter 排队 · Alt+Enter 引导', 'Enter 送信 · Ctrl+Enter キュー · Alt+Enter 指示', 'Enter kirim · Ctrl+Enter antrekan · Alt+Enter arahkan'],
  replyNow: ['अभी जवाब', 'ابھی جواب', 'رد الآن', 'Responder ahora', 'Répondre maintenant', 'Jetzt antworten', 'Responder agora', '立即回复', '今すぐ返信', 'Balas sekarang'],
  send: ['भेजें', 'بھیجیں', 'إرسال', 'Enviar', 'Envoyer', 'Senden', 'Enviar', '发送', '送信', 'Kirim'],
  queueMessage: ['कतार', 'قطار', 'أضف إلى القائمة', 'Encolar', 'Mettre en file', 'Einreihen', 'Enfileirar', '排队', 'キュー', 'Antrekan'],
  steerMessage: ['दिशा दें', 'رہنمائی', 'وجّه المهمة', 'Guiar', 'Orienter', 'Lenken', 'Orientar', '引导', '指示', 'Arahkan'],
  sessions: ["सत्र", "سیشنز", "الجلسات", "Sesiones", "Sessions", "Sitzungen", "Sessões", "会话", "セッション", "Sesi"],
  explorer: ["फ़ाइल एक्सप्लोरर", "فائل ایکسپلورر", "مستكشف الملفات", "Explorador", "Explorateur", "Datei-Explorer", "Explorador", "文件资源管理器", "ファイルエクスプローラー", "Penjelajah berkas"],
  scm: ["स्रोत नियंत्रण", "سورس کنٹرول", "التحكم بالمصدر", "Control de código fuente", "Contrôle de version", "Quellcodeverwaltung", "Controle de código-fonte", "源代码管理", "ソース管理", "Kontrol sumber"],
  filterSessions: ["सत्र खोजें…", "سیشنز تلاش کریں…", "تصفية الجلسات…", "Filtrar sesiones…", "Filtrer les sessions…", "Sitzungen filtern…", "Filtrar sessões…", "筛选会话…", "セッションを絞り込む…", "Filter sesi…"],
  filterFiles: ["फ़ाइलें खोजें…", "فائلیں تلاش کریں…", "تصفية الملفات…", "Filtrar archivos…", "Filtrer les fichiers…", "Dateien filtern…", "Filtrar arquivos…", "筛选文件…", "ファイルを絞り込む…", "Filter berkas…"],
  paletteHint: ["कमांड खोजें या चलाएँ", "کمانڈ تلاش کریں یا چلائیں", "ابحث عن أمر أو شغّله", "Buscar o ejecutar un comando", "Rechercher ou exécuter une commande", "Befehl suchen oder ausführen", "Buscar ou executar um comando", "搜索或运行命令", "コマンドを検索または実行", "Cari atau jalankan perintah"],
  askPlaceholder: ["DROPs को संदेश भेजें…", "DROPs کو پیغام بھیجیں…", "راسل DROPs…", "Escribe a DROPs…", "Écrire à DROPs…", "Nachricht an DROPs…", "Envie uma mensagem ao DROPs…", "给 DROPs 发消息…", "DROPs にメッセージを送る…", "Kirim pesan ke DROPs…"],
  hint: ["@ फ़ाइल जोड़ें · / कमांड · Enter भेजें · Shift+Enter नई पंक्ति", "@ فائل کا حوالہ · / کمانڈ · Enter بھیجیں · Shift+Enter نئی سطر", "@ للإشارة إلى ملف · / للأوامر · Enter للإرسال · Shift+Enter لسطر جديد", "@ para archivos · / para comandos · Enter para enviar · Shift+Enter para un salto de línea", "@ pour les fichiers · / pour les commandes · Entrée pour envoyer · Maj+Entrée pour un saut de ligne", "@ für Dateien · / für Befehle · Eingabetaste zum Senden · Umschalt+Eingabe für neue Zeile", "@ para arquivos · / para comandos · Enter para enviar · Shift+Enter para nova linha", "@ 引用文件 · / 命令 · Enter 发送 · Shift+Enter 换行", "@ でファイル参照 · / でコマンド · Enter で送信 · Shift+Enter で改行", "@ untuk berkas · / untuk perintah · Enter untuk kirim · Shift+Enter untuk baris baru"],
  plusBtnLabel: ["संदर्भ या कमांड जोड़ें", "حوالہ یا کمانڈ شامل کریں", "أضف سياقًا أو أمرًا", "Añadir contexto o comando", "Ajouter du contexte ou une commande", "Kontext oder Befehl hinzufügen", "Adicionar contexto ou comando", "添加上下文或命令", "コンテキストまたはコマンドを追加", "Tambahkan konteks atau perintah"],
  plusAttach: ["फ़ाइल संलग्न करें", "فائل منسلک کریں", "إرفاق ملف", "Adjuntar archivo", "Joindre un fichier", "Datei anhängen", "Anexar arquivo", "附加文件", "ファイルを添付", "Lampirkan berkas"],
  plusMention: ["फ़ाइल या फ़ोल्डर का उल्लेख करें", "فائل یا فولڈر کا حوالہ دیں", "الإشارة إلى ملف أو مجلد", "Mencionar un archivo o carpeta", "Mentionner un fichier ou un dossier", "Datei oder Ordner erwähnen", "Mencionar arquivo ou pasta", "引用文件或文件夹", "ファイルまたはフォルダーを参照", "Sebut berkas atau folder"],
  plusGit: ["Git बदलाव", "Git تبدیلیاں", "تغييرات Git", "Cambios de Git", "Modifications Git", "Git-Änderungen", "Alterações no Git", "Git 更改", "Git の変更", "Perubahan Git"],
  plusCommands: ["कमांड", "کمانڈز", "الأوامر", "Comandos", "Commandes", "Befehle", "Comandos", "命令", "コマンド", "Perintah"],
  tabPlan: ["अवलोकन", "جائزہ", "نظرة عامة", "Resumen", "Vue d’ensemble", "Übersicht", "Visão geral", "概览", "概要", "Ringkasan"],
  tabTasks: ["कार्य", "کام", "المهام", "Tareas", "Tâches", "Aufgaben", "Tarefas", "任务", "タスク", "Tugas"],
  tabChanges: ["बदलाव", "تبدیلیاں", "التغييرات", "Cambios", "Modifications", "Änderungen", "Alterações", "更改", "変更", "Perubahan"],
  tabMap: ["कोड मानचित्र", "کوڈ کا نقشہ", "خريطة الشفرة", "Mapa de código", "Carte du code", "Codeübersicht", "Mapa do código", "代码结构图", "コードマップ", "Peta kode"],
  tabProcesses: ["प्रक्रियाएँ", "عملیات", "العمليات", "Procesos", "Processus", "Prozesse", "Processos", "进程", "プロセス", "Proses"],
  tabBrowser: ["ब्राउज़र", "براؤزر", "المتصفح", "Navegador", "Navigateur", "Browser", "Navegador", "浏览器", "ブラウザー", "Peramban"],
  tabUsage: ["उपयोग", "استعمال", "الاستخدام", "Uso", "Utilisation", "Nutzung", "Uso", "用量", "使用量", "Penggunaan"],
  modePlan: ["योजना", "منصوبہ", "التخطيط", "Planificar", "Planifier", "Planen", "Planejar", "规划", "計画", "Rencana"],
  modeAsk: ["पूछें", "پوچھیں", "اسأل", "Preguntar", "Demander", "Nachfragen", "Perguntar", "询问", "確認", "Tanya"],
  modeAutoEdit: ["स्वतः संपादन", "خودکار تدوین", "تحرير تلقائي", "Edición automática", "Modification automatique", "Automatisch bearbeiten", "Edição automática", "自动编辑", "自動編集", "Edit otomatis"],
  modeYolo: ["पूर्ण स्वचालित", "مکمل خودکار", "تلقائي بالكامل", "Totalmente automático", "Automatisation complète", "Vollautomatisch", "Totalmente automático", "全自动", "完全自動", "Otomatis penuh"],
};
for (const [index, locale] of UI_LOCALES.entries()) {
  UI_STRINGS[locale] = Object.fromEntries(Object.entries(UI_LABELS).map(([key, values]) => [key, values[index]]));
}

// The words that are always on screen, by their English text. What is missing here stays English.
const BANGLA = {
  'Good morning.': 'সুপ্রভাত।', 'Good afternoon.': 'শুভ অপরাহ্ন।', 'Good evening.': 'শুভ সন্ধ্যা।', 'What shall we build?': 'আজ কী বানাব?',
  Chats: 'চ্যাট', Workspace: 'ওয়ার্কস্পেস', 'New chat': 'নতুন চ্যাট', Tools: 'টুল', Activity: 'কার্যকলাপ', 'All activity': 'সব কার্যকলাপ', Scheduled: 'নির্ধারিত কাজ', View: 'দেখা', 'Live panel': 'লাইভ প্যানেল', 'Chat options': 'চ্যাটের অপশন', Pin: 'পিন করুন', Unpin: 'পিন সরান', Rename: 'নাম বদলান', Export: 'এক্সপোর্ট', Share: 'শেয়ার', 'Make it shorter': 'ছোট করুন', 'Delete chat': 'চ্যাট মুছুন', 'Light or dark': 'আলো বা অন্ধকার', 'Keyboard shortcuts': 'কীবোর্ড শর্টকাট', Files: 'ফাইল', Search: 'খুঁজুন', Git: 'গিট', Projects: 'প্রজেক্ট',
  Plugins: 'প্লাগইন', Settings: 'সেটিংস',
  'Chat in its own worktree': 'আলাদা ওয়ার্কট্রি সেশন', 'Two chats side by side': 'পাশাপাশি দুটি চ্যাট', Browser: 'ব্রাউজার', Terminal: 'টার্মিনাল',
  'Lessons learned': 'শেখা বিষয়', 'Morning brief': 'সকালের সারাংশ', 'Import a chat': 'চ্যাট আনুন',
  'Code Map': 'কোড ম্যাপ', 'Live Browser': 'ব্রাউজার', 'Git Worktree': 'গিট ওয়ার্কট্রি',
  Done: 'শেষ', Stopped: 'থামানো', Stopping: 'থামছে', Error: 'সমস্যা', Idle: 'প্রস্তুত', Working: 'কাজ চলছে', Writing: 'লিখছে', Planning: 'প্ল্যান করছে',
  Connecting: 'সংযোগ হচ্ছে', Retrying: 'আবার চেষ্টা করছে', 'Waiting for model': 'মডেলের অপেক্ষায়', 'Needs approval': 'অনুমতি দরকার',
};
Object.assign(BANGLA, window.WORDS_BN);
const uiText = (text) => (document.documentElement.lang === 'bn' && Object.hasOwn(BANGLA, text) ? BANGLA[text] : text);
/** Sets those words again: after a change of the language, and when the home screen is drawn. */
function translateChrome() {
  for (const el of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.sdt-lbl, #sideTitle, .tb-nav button > span:first-child, .tb-menu-lbl:not(#bitTopLabel), .tb-more-menu > h2, #homeDock .dock-name, .hero-greet-1, .hero-greet-2, #connectModelBtn'))) {
    el.dataset.en ||= el.textContent.trim();
    const text = uiText(el.dataset.en);
    if (el.textContent !== text) el.textContent = text;
  }
  translatePage();
}
/** The fixed words of Projects, Activity and Plugins. What the user or a chat wrote is not touched. */
const PAGE_WORDS = '.pg-nav h1, .pg-nav button > span:not(.tb-count), .pg h1, .pg-in > h2, .pg-about, .st-empty b, .st-empty span, .shell-page .btn > span, .shell-page .btn, .post-acts span, .pj-open b, .pj-open small, .tb-back span';
const englishWords = new WeakMap();
function translatePage() {
  const page = document.querySelector('#page');
  if (!page) return;
  for (const el of page.querySelectorAll(PAGE_WORDS)) for (const child of el.childNodes) {
    const node = /** @type {Text} */ (child);
    if (node.nodeType !== 3 || !node.data.trim()) continue;
    if (!englishWords.has(node)) englishWords.set(node, node.data);
    const en = englishWords.get(node), text = uiText(en.trim());
    if (node.data !== text) node.data = text === en.trim() ? en : text;
  }
  for (const el of /** @type {NodeListOf<HTMLInputElement>} */ (page.querySelectorAll('input[placeholder]'))) {
    el.dataset.en ||= el.placeholder;
    el.placeholder = uiText(el.dataset.en);
  }
}

function applyI18n(lang) {
  const dict = UI_STRINGS[lang] || UI_STRINGS.en;
  document.documentElement.lang = Object.hasOwn(UI_STRINGS, lang) ? lang : 'en';
  translateChrome();
  const setText = (sel, txt) => { const el = document.querySelector(sel); if (el && txt) el.textContent = txt; };
  const setAttr = (sel, attr, txt) => { const el = document.querySelector(sel); if (el && txt) el.setAttribute(attr, txt); };
  setText('#explorerTitle', dict.explorer);
  setText('[data-side="scm"] .pane-head .grow', dict.scm);
  setAttr('#treeSearch', 'placeholder', dict.filterFiles);
  setAttr('#input', 'placeholder', homeWords() || dict.askPlaceholder);
  setText('#hint', dict.hint);
  setAttr('#plusBtn', 'title', dict.plusBtnLabel);
  setAttr('#plusBtn', 'aria-label', dict.plusBtnLabel);
  setAttr('#plusMenu', 'aria-label', dict.plusBtnLabel);
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const k = el.getAttribute('data-i18n');
    if (k && dict[k]) el.textContent = dict[k];
  });
  // Each tab is an icon plus a label (built in boot.js): change only the label and the tooltip, so the
  // icon and the badge stay.
  const setTabLabel = (tab, label) => {
    const b = document.querySelector(`#inspTabs button[data-tab="${tab}"]`);
    if (!b || !label) return;
    const lbl = b.querySelector('.lbl');
    if (lbl) lbl.textContent = label;
    b.setAttribute('title', label); b.setAttribute('aria-label', label);
  };
  setTabLabel('plan', dict.tabPlan);
  setTabLabel('tasks', dict.tabTasks);
  setTabLabel('changes', dict.tabChanges);
  setTabLabel('map', dict.tabMap);
  setTabLabel('terminal', dict.tabProcesses);
  setTabLabel('browser', dict.tabBrowser);
  setTabLabel('usage', dict.tabUsage);
  setText('#modeSeg button[data-mode="plan"]', dict.modePlan);
  setText('#modeSeg button[data-mode="ask"]', dict.modeAsk);
  setText('#modeSeg button[data-mode="auto-edit"]', dict.modeAutoEdit);
  setText('#modeSeg button[data-mode="yolo"]', dict.modeYolo);
  const sDict = SETTINGS_I18N[lang] || SETTINGS_I18N.en;
  const setModal = document.querySelector('.settings-page');
  if (setModal) {
    setText('.settings-page .set-title', sDict.settingsTitle);
    setAttr('.settings-page #setSearch', 'placeholder', sDict.searchSettings);
    setAttr('.settings-page #setEmpty', 'data-words', sDict.noSettingsMatch);
    setText('.settings-page #undoSettings', sDict.undo);
    setText('.settings-page #saveSettings', sDict.saveChanges);
    setModal.querySelectorAll('.set-nav [data-grp]').forEach((name) => { name.textContent = sDict[`setGrp_${name.getAttribute('data-grp')}`] || name.textContent; });
    setModal.querySelectorAll('.set-nav .nav[data-nav]').forEach((btn) => {
      const label = sDict[`setNav_${btn.getAttribute('data-nav')}`];
      if (label) btn.textContent = label;
    });
    setModal.querySelectorAll('.set-sec[data-sp] h2').forEach((h2) => {
      const k = h2.closest('.set-sec')?.getAttribute('data-sp');
      const label = k && sDict[`setNav_${k}`];
      if (label) h2.textContent = label;
    });
  }
}

window.UI_STRINGS = UI_STRINGS;
window.applyI18n = applyI18n;
window.uiText = uiText;
window.translateChrome = translateChrome;
window.translatePage = translatePage;
// Every page is drawn in parts, some of them later: new parts get their words when they arrive, before they are painted.
if (document.querySelector('#page')) new MutationObserver(translatePage).observe(document.querySelector('#page'), { childList: true, subtree: true });
