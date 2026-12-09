/* Desktop changelog entries live in assets/news.json, newest first. */
(function () {
  'use strict';
  const panel = document.getElementById('news-panel');
  const list = document.getElementById('news-items');
  if (!panel || !list) return;
  panel.open = !window.matchMedia('(max-width: 700px)').matches;

  // Keep details open until the closing animation finishes so its contents
  // remain visible while the panel contracts. Native summary keyboard support
  // still dispatches a click, and reduced-motion users get the native toggle.
  const summary = panel.querySelector('summary');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let animation = null;
  let opening = panel.open;
  summary.addEventListener('click', event => {
    if (reducedMotion.matches) {
      if (animation) {
        animation.cancel();
        animation = null;
        panel.style.height = '';
        panel.style.overflow = '';
        panel.open = opening;
      }
      return;
    }
    event.preventDefault();
    const startHeight = panel.offsetHeight;
    const shouldOpen = animation ? !opening : !panel.open;
    if (animation) animation.cancel();
    opening = shouldOpen;
    panel.style.overflow = 'hidden';
    panel.style.height = '';
    if (shouldOpen) panel.open = true;
    const endHeight = shouldOpen ? panel.offsetHeight : summary.offsetHeight;
    animation = panel.animate(
      [{ height: startHeight + 'px' }, { height: endHeight + 'px' }],
      { duration: 220, easing: 'cubic-bezier(.2, .8, .2, 1)' }
    );
    animation.onfinish = () => {
      panel.open = shouldOpen;
      panel.style.height = '';
      panel.style.overflow = '';
      animation = null;
    };
  });

  function httpUrl(value) {
    try {
      const url = new URL(value, location.href);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    } catch (_) { return null; }
  }

  function message(text) {
    const p = document.createElement('p');
    p.className = 'news-message';
    p.textContent = text;
    list.replaceChildren(p);
  }

  fetch('./assets/news.json').then(response => {
    if (!response.ok) throw new Error('Updates unavailable');
    return response.json();
  }).then(items => {
    if (!Array.isArray(items)) throw new Error('Invalid updates data');
    const cards = document.createDocumentFragment();
    let count = 0;
    items.forEach(item => {
      if (!item || typeof item.title !== 'string' || !item.title.trim()) return;
      const url = typeof item.url === 'string' ? httpUrl(item.url) : null;
      const card = document.createElement('article');
      card.className = 'news-card';
      const imageUrl = typeof item.image === 'string' ? httpUrl(item.image) : null;
      if (imageUrl) {
        const image = document.createElement('img');
        image.className = 'news-image';
        image.src = imageUrl;
        image.alt = '';
        image.loading = 'lazy';
        image.addEventListener('error', () => image.remove());
        card.appendChild(image);
      }
      const body = document.createElement('span');
      body.className = 'news-card-body';
      const meta = [item.date, item.type].filter(value => typeof value === 'string' && value.trim());
      if (meta.length) {
        const label = document.createElement('span');
        label.className = 'news-source';
        label.textContent = meta.join(' \u00b7 ');
        body.appendChild(label);
      }
      const title = document.createElement('span');
      title.className = 'news-title';
      title.textContent = item.title;
      body.appendChild(title);
      if (typeof item.description === 'string' && item.description.trim()) {
        const description = document.createElement('span');
        description.className = 'news-description';
        description.textContent = item.description;
        body.appendChild(description);
      }
      if (Array.isArray(item.changes)) {
        const changes = item.changes.filter(change => typeof change === 'string' && change.trim());
        if (changes.length) {
          const ul = document.createElement('ul');
          ul.className = 'news-changes';
          changes.forEach(change => {
            const li = document.createElement('li');
            li.textContent = change;
            ul.appendChild(li);
          });
          body.appendChild(ul);
        }
      }
      if (url) {
        const link = document.createElement('a');
        link.className = 'news-link';
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = typeof item.linkLabel === 'string' && item.linkLabel.trim() ? item.linkLabel : 'Learn more';
        body.appendChild(link);
      }
      card.appendChild(body);
      cards.appendChild(card);
      count++;
    });
    if (count) list.replaceChildren(cards);
    else message('No updates yet.');
  }).catch(() => message('Updates are unavailable right now.'));
})();
