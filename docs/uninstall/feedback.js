(() => {
  const params = new URLSearchParams(location.search);
  const lang = (params.get('lang') || navigator.language).toLowerCase();
  const russian = lang.startsWith('ru');
  const translations = {
    privacy: 'Конфиденциальность', eyebrow: 'СПАСИБО, ЧТО ПОПРОБОВАЛИ',
    title: 'Прежде чем уйти,<br><em>что можно улучшить?</em>',
    intro: 'Ваш отзыв поможет сделать расширение удобнее. Достаточно одного короткого ответа.',
    reasonLabel: 'Почему вы удалили расширение?',
    not_working: 'Что-то не работает', translation: 'Не устраивает перевод', confusing: 'Неудобно пользоваться',
    limits: 'Не подходят лимиты', missing: 'Не хватает нужной функции', not_needed: 'Пока не нужно', other: 'Другая причина',
    commentLabel: 'Хотите что-то добавить? <small>Необязательно</small>',
    emailLabel: 'Email <small>Необязательно — если хотите получить ответ</small>',
    detailsLabel: 'Добавить подробности <small>Необязательно</small>',
    stepLabel: 'На каком шаге возникла проблема?', stepNone: 'Выберите шаг', stepOpen: 'Открытие панели',
    stepSubtitles: 'Загрузка субтитров', stepTranslation: 'Перевод', stepExport: 'Скачивание или копирование', stepOther: 'Другое',
    languagesLabel: 'С какого языка на какой вы переводили?',
    diagnosticsLabel: 'Приложить версию браузера, операционную систему, язык интерфейса и часовой пояс, чтобы помочь разобраться.',
    submit: 'Отправить отзыв', note: 'Ответ и время отправки (по часам вашего устройства) передаются через Google Forms. Технические сведения прикладываются, только если отмечена галочка выше. Не указывайте пароли и другую конфиденциальную информацию.',
    skip: 'Пропустить и перейти на сайт', thanks: 'Спасибо, что помогаете нам стать лучше.', footer: 'Честная обратная связь. Больше пользы.',
  };
  if (russian) {
    document.documentElement.lang = 'ru';
    document.title = 'Обратная связь — Subtitles for YouTube';
    document.querySelectorAll('[data-copy]').forEach(element => {
      const value = translations[element.dataset.copy];
      if (value) element.innerHTML = value;
    });
    document.getElementById('comment').placeholder = 'Что произошло или что хотелось бы изменить?';
    document.getElementById('translation-languages').placeholder = 'Например: английский → чешский';
  }
  const form = document.getElementById('feedback-form');
  const comment = document.getElementById('comment');
  function technicalDetails() {
    // Use only coarse, already-available browser information, never high-entropy
    // device hints, cookies, account identifiers, URLs or subtitle contents.
    const ua = navigator.userAgent;
    const browser = /Edg\/(\d+)/.exec(ua) || /OPR\/(\d+)/.exec(ua) || /Firefox\/(\d+)/.exec(ua) || /Chrome\/(\d+)/.exec(ua) || /Version\/(\d+).*Safari/.exec(ua);
    const name = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Unknown';
    const platform = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Macintosh|Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Unknown';
    let zone = 'Unknown';
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || zone; } catch { /* Optional metadata must not prevent feedback. */ }
    return [
      `Browser (reported): ${name}${browser ? ` ${browser[1]}` : ''}`,
      `OS (reported): ${platform}`,
      `Browser language: ${navigator.language}`,
      `Form language: ${russian ? 'ru' : 'en'}`,
      `Time zone: ${zone}`,
    ];
  }
  let generated = null;
  form.addEventListener('submit', event => {
    const selected = form.querySelector('input[name="reason"]:checked');
    if (!selected) { event.preventDefault(); return; }
    // Submit through normal browser navigation. Google shows the actual result;
    // never claim success based on an unreadable cross-origin fetch response.
    generated?.remove();
    generated = document.createElement('input');
    generated.type = 'hidden';
    generated.name = 'entry.440991757';
    const labels = { not_working: 'Something did not work', translation: 'Translation quality', confusing: 'Hard to use', limits: 'Usage limits', missing: 'Missing feature', not_needed: 'Not needed right now', other: 'Other' };
    const version = params.get('version');
    const steps = { open: 'Opening panel', subtitles: 'Loading subtitles', translation: 'Translating', export: 'Downloading or copying', other: 'Other' };
    const step = document.getElementById('problem-step').value;
    const languages = document.getElementById('translation-languages').value.trim();
    const lines = [
      'Uninstall feedback',
      `Submitted at (device clock, UTC): ${new Date().toISOString()}`,
      `Reason: ${labels[selected.value]}`,
    ];
    if (comment.value.trim()) lines.push(`Comment: ${comment.value.trim()}`);
    if (version && /^[\d.]{1,32}$/.test(version)) lines.push(`Extension version: ${version}`);
    if (steps[step]) lines.push(`Problem step: ${steps[step]}`);
    if (languages) lines.push(`Translation languages (user provided): ${languages}`);
    if (document.getElementById('include-diagnostics').checked) lines.push(...technicalDetails());
    generated.value = lines.join('\n');
    form.appendChild(generated);
    comment.removeAttribute('name');
  });
  window.addEventListener('pageshow', () => {
    generated?.remove(); generated = null;
    comment.name = 'entry.440991757';
  });
})();
