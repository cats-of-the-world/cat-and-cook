(() => {
  const cards = Array.from(document.querySelectorAll('.card'));
  const search = document.getElementById('search');
  const chips = Array.from(document.querySelectorAll('[data-source-filter]'));
  const tagSelect = document.getElementById('tag-filter');
  const count = document.getElementById('result-count');
  const none = document.getElementById('no-results');
  if (!search || !cards.length) return;

  const total = cards.length;
  let source = 'all';

  const fold = (value) =>
    String(value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

  const setSource = (value) => {
    source = value;
    for (const chip of chips) {
      chip.setAttribute('aria-pressed', String(chip.dataset.sourceFilter === value));
    }
  };

  const apply = () => {
    const query = fold(search.value.trim());
    const tag = tagSelect ? tagSelect.value : '';
    let shown = 0;

    for (const card of cards) {
      const tags = (card.dataset.tags || '').split('|');
      const match =
        (!query || card.dataset.search.includes(query)) &&
        (source === 'all' || card.dataset.source === source) &&
        (!tag || tags.includes(tag));
      card.hidden = !match;
      if (match) shown += 1;
    }

    if (count) {
      count.textContent =
        shown === total ? `${total} recipe${total === 1 ? '' : 's'}` : `${shown} of ${total} recipes`;
    }
    if (none) none.hidden = shown !== 0;
  };

  search.addEventListener('input', apply);
  for (const chip of chips) {
    chip.addEventListener('click', () => {
      setSource(chip.dataset.sourceFilter);
      apply();
    });
  }
  if (tagSelect) tagSelect.addEventListener('change', apply);

  const params = new URLSearchParams(window.location.search);
  const wantedTag = params.get('tag');
  if (wantedTag && tagSelect && Array.from(tagSelect.options).some((option) => option.value === wantedTag)) {
    tagSelect.value = wantedTag;
  }
  const wantedSource = params.get('source');
  if (wantedSource && chips.some((chip) => chip.dataset.sourceFilter === wantedSource)) {
    setSource(wantedSource);
  }

  apply();

  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    ) {
      return;
    }
    event.preventDefault();
    search.focus();
  });
})();
