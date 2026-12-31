// Shared webview client code for the Citations and Glossary views.
//
// Both views are the same shape — a search box with three toggles, three popup
// menus, and a virtualised-looking tree of rows — over different models. Keeping
// the chrome here means a fix to menu keyboard handling or to search
// highlighting lands in both views at once, and the two view scripts contain
// only the part that is genuinely different: how a row is drawn.
//
// Exposed as one global rather than an ES module because a webview script is
// loaded with a CSP nonce and no module resolver.
(function () {
	'use strict';

	// ---- Icons ------------------------------------------------------------
	// Inline SVG paths, so no icon-font asset is needed and the bundle stays
	// offline and dependency-free. `currentColor` makes them follow the theme.

	/**
	 * @param {string} d Path data.
	 * @param {string} [cls] Extra class on the wrapping span.
	 * @returns {string}
	 */
	const svg = (d, cls) =>
		`<span class="${cls || ''}"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="${d}"/></svg></span>`;

	/** @type {Record<string, string>} */
	const ICON = {
		chevron: 'M6 4l4 4-4 4V4z',
		references: 'M2 3h9v2H2V3zm0 4h9v2H2V7zm0 4h6v2H2v-2zm11-6l3 3-3 3V5z',
		warning: 'M8 2l6 11H2L8 2zm-1 4v3h2V6H7zm0 4v2h2v-2H7z',
		error: 'M8 1a7 7 0 100 14A7 7 0 008 1zm3 9.5L9.5 12 8 10.5 6.5 12 5 10.5 6.5 9 5 7.5 6.5 6 8 7.5 9.5 6 11 7.5 9.5 9 11 10.5z',
		question:
			'M8 1a7 7 0 100 14A7 7 0 008 1zm.9 10.9H7.1v-1.8h1.8v1.8zm.1-3.2c-.5.4-.6.6-.6 1.1H7c0-.9.3-1.4.9-1.9.5-.4.7-.6.7-1 0-.5-.4-.8-1-.8s-1 .3-1.1 1L5 6c.2-1.2 1.2-2 2.6-2 1.5 0 2.5.8 2.5 2 0 .8-.4 1.3-1.1 1.7z',
		file: 'M4 1h6l3 3v11H4V1zm5 1v3h3L9 2z',
		copy: 'M4 2h6v2h2v10H6v-2H4V2zm1 1v8h1V4h5V3H5zm2 3h4v7H7V6z',
		// "Go to definition" — an open book, evoking the bibliography or glossary.
		gotoDef: 'M7 4C5 3 3 3 1 3.5v8C3 11 5 11 7 12V4zm2 0c2-1 4-1 6-.5v8c-2-.5-4-.5-6 .5V4z',
		graph: 'M2 2h1v11h11v1H2V2zm3 7h1v3H5V9zm3-3h1v6H8V6zm3 1h1v5h-1V7z',
		check: 'M6.5 11.5L3 8l1-1 2.5 2.5L12 4l1 1-6.5 6.5z',
		// Glossary: an "Aa" style word mark reduced to a book with a bookmark.
		glossary: 'M3 1h9a1 1 0 011 1v13l-3-2-3 2V2H3v13h1v1H2V2a1 1 0 011-1zm5 1v11.2l2-1.3 2 1.3V2H8z',
		// Acronym: three short bars, evoking a shortened form.
		acronym: 'M2 4h5v2H2V4zm7 0h5v2H9V4zM2 10h12v2H2v-2z',
		// Label: a luggage-tag outline with its eyelet.
		tag: 'M1.5 1.5h6.2l6.8 6.8-6.2 6.2L1.5 7.7V1.5zm1.5 1.5v4.1l5.3 5.3 4.1-4.1L8.1 3H3zm1.6.9a1.2 1.2 0 110 2.4 1.2 1.2 0 010-2.4z',
	};

	// ---- Text helpers -----------------------------------------------------

	/**
	 * @param {string | number} text
	 * @returns {string}
	 */
	function escapeHtml(text) {
		return String(text).replace(
			/[&<>"']/g,
			(c) =>
				/** @type {Record<string, string>} */ ({
					'&': '&amp;',
					'<': '&lt;',
					'>': '&gt;',
					'"': '&quot;',
					"'": '&#39;',
				})[c],
		);
	}

	/**
	 * @param {string} text
	 * @returns {string}
	 */
	function escapeRegExp(text) {
		return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	}

	/**
	 * Build the same matcher the extension uses, for presentational highlighting.
	 * Returns null for an empty or invalid query, in which case nothing is marked.
	 */
	/**
	 * @param {LatexSearchState} state
	 * @returns {RegExp | null}
	 */
	function highlightRegex(state) {
		if (!state.query) {
			return null;
		}
		let body = state.useRegex ? state.query : escapeRegExp(state.query);
		if (state.matchWholeWord) {
			body = `\\b(?:${body})\\b`;
		}
		try {
			return new RegExp(body, state.matchCase ? 'gu' : 'giu');
		} catch {
			return null;
		}
	}

	/**
	 * Escape `text`, wrapping query matches in a highlight span.
	 *
	 * @param {string} text
	 * @param {RegExp | null} re
	 * @returns {string}
	 */
	function highlight(text, re) {
		if (!re) {
			return escapeHtml(text);
		}
		re.lastIndex = 0;
		let out = '';
		let last = 0;
		let m;
		// Guard against a zero-width match looping forever.
		let guard = 0;
		while ((m = re.exec(text)) !== null && guard++ < 10000) {
			if (m.index >= last) {
				out += escapeHtml(text.slice(last, m.index));
				out += `<span class="match">${escapeHtml(m[0])}</span>`;
				last = m.index + m[0].length;
			}
			if (m[0].length === 0) {
				re.lastIndex++;
			}
		}
		out += escapeHtml(text.slice(last));
		return out;
	}

	// ---- Row chrome -------------------------------------------------------

	/**
	 * @param {string} name Key into {@link ICON}.
	 * @param {string} [extraClass]
	 * @returns {string}
	 */
	function rowIcon(name, extraClass) {
		return `<span class="row-icon ${extraClass || ''}">${svg(ICON[name])}</span>`;
	}

	/**
	 * @param {boolean} isExpandable
	 * @returns {string}
	 */
	function twisty(isExpandable) {
		return `<span class="twisty ${isExpandable ? '' : 'spacer'}">${isExpandable ? svg(ICON.chevron) : ''}</span>`;
	}

	/**
	 * Turn grouped options into menu items, inserting a separator between groups.
	 *
	 * @param {readonly { id: string; label: string; group?: string }[] | undefined} opts
	 * @returns {LatexMenuItem[]}
	 */
	function toMenuItems(opts) {
		/** @type {LatexMenuItem[]} */
		const items = [];
		/** @type {string | undefined} */
		let prevGroup;
		for (const opt of opts || []) {
			if (prevGroup !== undefined && opt.group !== prevGroup) {
				items.push({ sep: true });
			}
			items.push({ id: opt.id, label: opt.label });
			prevGroup = opt.group;
		}
		return items;
	}

	// ---- Popup menu bar ---------------------------------------------------

	/**
	 * Wire a set of toolbar buttons to their popup menus.
	 *
	 * Each spec is `{ key, button, menu, title, items(), current(), onPick(id) }`.
	 * Items and the current selection are read lazily at open time so a menu always
	 * reflects the latest state pushed from the extension.
	 */
	/**
	 * @param {readonly LatexMenuSpec[]} specs
	 * @returns {{ open(key: string): void; close(): void }}
	 */
	function createMenuBar(specs) {
		/** @param {LatexMenuSpec} spec */
		function render(spec) {
			const currentId = spec.current();
			let html = `<div class="menu-title">${escapeHtml(spec.title)}</div>`;
			for (const item of spec.items()) {
				if (item.sep) {
					html += '<div class="menu-separator"></div>';
					continue;
				}
				const selected = item.id === currentId;
				html += `<button class="menu-item ${selected ? 'selected' : ''}" role="menuitemradio" aria-checked="${selected}" data-id="${escapeHtml(item.id)}">
					<span class="check">${svg(ICON.check)}</span><span>${escapeHtml(item.label)}</span></button>`;
			}
			spec.menu.innerHTML = html;
			spec.menu.querySelectorAll('.menu-item').forEach((el) => {
				const id = el.getAttribute('data-id');
				if (id === null) {
					return;
				}
				el.addEventListener('click', () => {
					spec.onPick(id);
					close();
				});
			});
		}

		function close() {
			for (const spec of specs) {
				spec.menu.hidden = true;
				spec.button.classList.remove('active');
				spec.button.setAttribute('aria-expanded', 'false');
			}
		}

		/** @param {string} key */
		function open(key) {
			const spec = specs.find((s) => s.key === key);
			if (!spec) {
				return;
			}
			const wasOpen = !spec.menu.hidden;
			close();
			if (wasOpen) {
				return;
			}
			render(spec);
			spec.menu.hidden = false;
			spec.button.classList.add('active');
			spec.button.setAttribute('aria-expanded', 'true');
		}

		for (const spec of specs) {
			spec.button.addEventListener('click', (event) => {
				event.stopPropagation();
				open(spec.key);
			});
		}
		document.addEventListener('click', (event) => {
			// `target` is an `EventTarget`, which has no `closest`. Anything that is
			// not an `Element` cannot be inside a menu anchor, so it closes the menu.
			const target = event.target instanceof Element ? event.target : null;
			if (!target?.closest('.menu-anchor')) {
				close();
			}
		});
		document.addEventListener('keydown', (event) => {
			if (event.key === 'Escape') {
				close();
			}
		});

		return { open, close };
	}

	// ---- Search box wiring ------------------------------------------------

	/**
	 * Wire the search input and its three toggles to a state object.
	 *
	 * `onChange` is debounced for typing but immediate for a toggle, matching how
	 * VS Code's own Search panel feels.
	 */
	/**
	 * @param {LatexSearchRefs} refs
	 * @param {() => LatexSearchState} getState
	 * @param {() => void} onChange
	 * @returns {{ sync(state: LatexSearchState): void }}
	 */
	function createSearchBox(refs, getState, onChange) {
		/** @type {number | undefined} */
		let debounceTimer;

		refs.input.addEventListener('input', () => {
			getState().query = refs.input.value;
			clearTimeout(debounceTimer);
			debounceTimer = setTimeout(onChange, 150);
		});
		refs.input.addEventListener('keydown', (event) => {
			if (event.key === 'Escape' && refs.input.value) {
				refs.input.value = '';
				getState().query = '';
				clearTimeout(debounceTimer);
				onChange();
				event.stopPropagation();
			}
		});

		/** @type {[HTMLElement, 'matchCase' | 'matchWholeWord' | 'useRegex'][]} */
		const toggles = [
			[refs.matchCase, 'matchCase'],
			[refs.matchWholeWord, 'matchWholeWord'],
			[refs.useRegex, 'useRegex'],
		];
		for (const [element, key] of toggles) {
			element.addEventListener('click', () => {
				const state = getState();
				state[key] = !state[key];
				onChange();
			});
		}

		/**
		 * Reflect the current state onto the controls.
		 *
		 * @param {LatexSearchState} state
		 */
		function sync(state) {
			if (document.activeElement !== refs.input) {
				refs.input.value = state.query;
			}
			refs.matchCase.setAttribute('aria-pressed', String(state.matchCase));
			refs.matchWholeWord.setAttribute('aria-pressed', String(state.matchWholeWord));
			refs.useRegex.setAttribute('aria-pressed', String(state.useRegex));
		}

		return { sync };
	}

	/**
	 * Show the "N of M" line, or the regex error, under the search row.
	 *
	 * @param {HTMLElement} element
	 * @param {HTMLElement} box
	 * @param {LatexResultInfo} options
	 */
	function syncResultInfo(element, box, options) {
		if (options.regexError) {
			element.hidden = false;
			element.classList.add('error');
			element.textContent = 'Invalid regular expression';
			box.classList.add('invalid');
			return;
		}
		box.classList.remove('invalid');
		if (options.filtering) {
			element.hidden = false;
			element.classList.remove('error');
			element.textContent = options.text;
		} else {
			element.hidden = true;
			element.classList.remove('error');
		}
	}

	window.LatexView = {
		svg,
		ICON,
		escapeHtml,
		escapeRegExp,
		highlightRegex,
		highlight,
		rowIcon,
		twisty,
		toMenuItems,
		createMenuBar,
		createSearchBox,
		syncResultInfo,
	};
})();
