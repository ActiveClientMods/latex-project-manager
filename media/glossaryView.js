// Webview client for the LaTeX Glossary view. Renders the model pushed from the
// extension and posts UI-state changes and navigation requests back. Search,
// filter and sort decisions are all made in the extension
// (model/glossaryViewModel.ts); this file reflects them and draws the list.
//
// Toolbar, menus, icons and highlighting come from viewCommon.js, shared with
// the Citations view.
/**
 * @typedef {import("../src/model/webviewProtocol.js").WireUiState} WireUiState
 * @typedef {import("../src/model/webviewProtocol.js").WireUiStateMenuKey} WireUiStateMenuKey
 * @typedef {import("../src/model/webviewProtocol.js").WireMenuOptions} WireMenuOptions
 * @typedef {import("../src/model/webviewProtocol.js").WireGlossaryUsage} WireGlossaryUsage
 * @typedef {import("../src/model/webviewProtocol.js").WireGlossaryEntry} WireGlossaryEntry
 * @typedef {import("../src/model/webviewProtocol.js").WireGlossaryModel} WireGlossaryModel
 * @typedef {import("../src/model/webviewProtocol.js").GlossaryUpdateMessage} GlossaryUpdateMessage
 *
 * One usage with the index it holds in its entry's list, which is what
 * navigation resolves through.
 * @typedef {{ usage: WireGlossaryUsage; idx: number }} FileItem
 *
 * One entry as it appears under a file in the file-primary outline.
 * @typedef {{ scope: string; key: string; undef: boolean; entry: WireGlossaryEntry | undefined; items: FileItem[] }} FileEntry
 *
 * @typedef {{ relPath: string; count: number; entries: Map<string, FileEntry> }} FileGroup
 */
(function () {
	'use strict';
	const vscode = acquireVsCodeApi();
	const V = window.LatexView;

	// ---- Local UI state ---------------------------------------------------

	/** @type {WireUiState} */
	let state = {
		query: '',
		matchCase: false,
		matchWholeWord: false,
		useRegex: false,
		filter: 'all',
		sort: 'count-desc',
		groupBy: 'entry',
	};
	/** @type {WireGlossaryModel | null} */
	let model = null;
	let showOverview = true;
	/** @type {Set<string>} */
	const expanded = new Set();
	/** @type {WireMenuOptions} */
	let options = { groups: [], filters: [], sorts: [] };

	// ---- DOM refs ---------------------------------------------------------

	/**
	 * Look up an element the HTML shell is required to contain.
	 *
	 * Throwing beats a silent `null`: the shell and this script ship together, so
	 * a missing id is a bug in the extension, and failing loudly in the webview
	 * console is how it gets noticed rather than rendering an empty panel.
	 *
	 * @param {string} id
	 * @returns {HTMLElement}
	 */
	const $ = (id) => {
		const element = document.getElementById(id);
		if (!element) {
			throw new Error(`webview shell is missing #${id}`);
		}
		return element;
	};

	/**
	 * As {@link $}, for an element that must be an `<input>`.
	 *
	 * @param {string} id
	 * @returns {HTMLInputElement}
	 */
	const $input = (id) => {
		const element = $(id);
		if (!(element instanceof HTMLInputElement)) {
			throw new Error(`#${id} is not an <input>`);
		}
		return element;
	};

	const searchBox = $('searchBox');
	const content = $('content');
	const resultInfo = $('resultInfo');
	const groupBtn = $('btnGroup');
	const filterBtn = $('btnFilter');
	const sortBtn = $('btnSort');

	const search = V.createSearchBox(
		{
			input: $input('search'),
			matchCase: $('tgCase'),
			matchWholeWord: $('tgWord'),
			useRegex: $('tgRegex'),
		},
		() => state,
		() => {
			syncToolbar();
			pushState();
		},
	);

	V.createMenuBar([
		{
			key: 'group',
			button: groupBtn,
			menu: $('groupMenu'),
			title: 'Group by',
			items: () => V.toMenuItems(options.groups),
			current: () => state.groupBy,
			onPick: (id) => setOption('groupBy', id),
		},
		{
			key: 'filter',
			button: filterBtn,
			menu: $('filterMenu'),
			title: 'Show',
			items: () => V.toMenuItems(options.filters),
			current: () => state.filter,
			onPick: (id) => setOption('filter', id),
		},
		{
			key: 'sort',
			button: sortBtn,
			menu: $('sortMenu'),
			title: 'Sort by',
			items: () => V.toMenuItems(options.sorts),
			current: () => state.sort,
			onPick: (id) => setOption('sort', id),
		},
	]);

	/**
	 * @param {WireUiStateMenuKey} key
	 * @param {string} value
	 */
	function setOption(key, value) {
		state[key] = value;
		syncToolbar();
		pushState();
	}

	// ---- Rendering --------------------------------------------------------

	function render() {
		syncToolbar();
		if (!model) {
			content.innerHTML = '';
			return;
		}
		if (!model.hasGlossary && model.undefinedKeys.length === 0) {
			content.innerHTML =
				'<div class="empty">No glossary entries found yet.<br />Declare entries with <code>\\newacronym</code> or <code>\\newglossaryentry</code> — for example in <code>content/glossary.tex</code> — to see their usage here.</div>';
			return;
		}

		const re = V.highlightRegex(state);
		/** @type {string[]} */
		const html = [];

		if (showOverview && !model.filtering) {
			html.push(renderOverview(model));
		}

		if (isFilePrimary()) {
			html.push(renderFilePrimary(model, re));
		} else {
			for (const entry of model.entries) {
				html.push(renderEntry(entry, re));
			}
			if (model.undefinedKeys.length > 0) {
				html.push(renderUndefinedSection(model, re));
			}
			if (model.entries.length === 0 && model.undefinedKeys.length === 0) {
				html.push('<div class="empty">No glossary entries match the current search and filter.</div>');
			}
		}

		content.innerHTML = html.join('');
	}

	function isFilePrimary() {
		return state.groupBy === 'file' || state.groupBy === 'file-entry';
	}

	/**
	 * @param {WireGlossaryModel} model
	 * @returns {string}
	 */
	function renderOverview(model) {
		const s = model.stats;
		const isOpen = expanded.has('overview');
		let html = `<div class="row group-header ${isOpen ? 'expanded' : ''}" data-kind="overview">
			${V.twisty(true)}${V.rowIcon('graph')}<span class="label">Overview</span>
			<span class="description">${s.totalEntries} entries · ${s.totalUsages} usages</span></div>`;
		if (isOpen) {
			/** @type {[string, number, string][]} */
			const lines = [
				['Total entries', s.totalEntries, 'glossary'],
				['Used', s.usedEntries, 'glossary'],
				['Unused', s.unusedEntries, 'warning'],
				['Total usages', s.totalUsages, 'references'],
			];
			for (const [label, value, icon] of lines) {
				html += `<div class="row indent-1">${V.twisty(false)}${V.rowIcon(icon)}<span class="label">${label}</span><span class="spacer-flex"></span><span class="count-badge">${value}</span></div>`;
			}
		}
		return html;
	}

	/**
	 * The short, human-readable form shown next to an entry's key.
	 *
	 * @param {WireGlossaryEntry} entry
	 * @returns {string}
	 */
	function entryDescription(entry) {
		if (entry.kind === 'acronym' || entry.kind === 'abbreviation') {
			return entry.long ? V.escapeHtml(entry.long) : '';
		}
		return entry.description ? V.escapeHtml(entry.description) : entry.name ? V.escapeHtml(entry.name) : '';
	}

	/**
	 * @param {WireGlossaryEntry} entry
	 * @returns {string}
	 */
	function entryTooltip(entry) {
		const parts = [entry.key, entry.kind];
		if (entry.short) {
			parts.push('short: ' + entry.short);
		}
		if (entry.long) {
			parts.push('long: ' + entry.long);
		}
		parts.push(entry.used ? entry.count + ' usage' + (entry.count === 1 ? '' : 's') : 'Unused');
		return parts.join(' · ');
	}

	/**
	 * @param {WireGlossaryEntry} entry
	 * @param {RegExp | null} re
	 * @returns {string}
	 */
	function renderEntry(entry, re) {
		const isOpen = expanded.has('entry:' + entry.key);
		const iconName = entry.kind === 'acronym' || entry.kind === 'abbreviation' ? 'acronym' : 'glossary';
		const icon = entry.used ? iconName : 'warning';
		const iconClass = entry.used ? '' : 'warning';
		const badge = entry.used
			? `<span class="count-badge">${entry.count}×</span>`
			: '<span class="tag">unused</span>';

		let html = `<div class="row ${isOpen ? 'expanded' : ''}" data-kind="entry" data-key="${V.escapeHtml(entry.key)}" data-expandable="${entry.used ? '1' : '0'}" title="${V.escapeHtml(entryTooltip(entry))}">
			${V.twisty(entry.used)}${V.rowIcon(icon, iconClass)}
			<span class="label">${V.highlight(entry.key, re)}</span>
			${badge}
			<span class="description">${entryDescription(entry)}</span>
			<span class="spacer-flex"></span>
			<span class="actions">
				<button class="action" data-action="def" data-key="${V.escapeHtml(entry.key)}" title="Go to Definition">${V.svg(V.ICON.gotoDef)}</button>
				<button class="action" data-action="copy" data-key="${V.escapeHtml(entry.key)}" title="Copy Entry Key">${V.svg(V.ICON.copy)}</button>
			</span></div>`;

		if (isOpen) {
			html += renderUsages(entry.usages, 'entry', entry.key, 'indent-1');
		}
		return html;
	}

	/**
	 * @param {readonly WireGlossaryUsage[]} usages
	 * @param {string} scope
	 * @param {string} key
	 * @param {string} indentClass
	 * @returns {string}
	 */
	function renderUsages(usages, scope, key, indentClass) {
		if (state.groupBy === 'entry-file') {
			return renderUsagesByFile(usages, scope, key, indentClass);
		}
		let html = '';
		usages.forEach((usage, idx) => {
			html += usageRow(usage, idx, scope, key, indentClass, usage.relPath + ':' + usage.displayLine);
		});
		return html;
	}

	/**
	 * @param {WireGlossaryUsage} usage
	 * @param {number} idx
	 * @param {string} scope
	 * @param {string} key
	 * @param {string} indentClass
	 * @param {string} label
	 * @returns {string}
	 */
	function usageRow(usage, idx, scope, key, indentClass, label) {
		return `<div class="row ${indentClass}" data-kind="usage" data-scope="${scope}" data-key="${V.escapeHtml(key)}" data-idx="${idx}" title="\\${V.escapeHtml(usage.command)} in ${V.escapeHtml(usage.relPath)} (line ${usage.displayLine})">
			${V.twisty(false)}${V.rowIcon('file')}
			<span class="label">${V.escapeHtml(label)}</span>
			<span class="description">${V.escapeHtml(usage.lineText)}</span></div>`;
	}

	/**
	 * @param {readonly WireGlossaryUsage[]} usages
	 * @param {string} scope
	 * @param {string} key
	 * @param {string} indentClass
	 * @returns {string}
	 */
	function renderUsagesByFile(usages, scope, key, indentClass) {
		/** @type {Map<string, FileItem[]>} */
		const groups = new Map();
		usages.forEach((usage, idx) => {
			let group = groups.get(usage.relPath);
			if (!group) {
				group = [];
				groups.set(usage.relPath, group);
			}
			group.push({ usage, idx });
		});

		const childIndent = indentClass === 'indent-2' ? 'indent-3' : 'indent-2';
		let html = '';
		for (const [relPath, items] of groups) {
			html += `<div class="row ${indentClass} file-group" data-kind="fileGroup" data-scope="${scope}" data-key="${V.escapeHtml(key)}" data-idx="${items[0].idx}" title="${V.escapeHtml(relPath)} · ${items.length} usage${items.length === 1 ? '' : 's'}">
				${V.twisty(false)}${V.rowIcon('file')}
				<span class="label">${V.escapeHtml(relPath)}</span>
				<span class="count-badge">${items.length}×</span></div>`;
			for (const { usage, idx } of items) {
				html += usageRow(usage, idx, scope, key, childIndent, 'line ' + usage.displayLine);
			}
		}
		return html;
	}

	/**
	 * @param {WireGlossaryModel} model
	 * @param {RegExp | null} re
	 * @returns {string}
	 */
	function renderUndefinedSection(model, re) {
		const isOpen = expanded.has('undefinedRoot');
		const count = model.undefinedKeys.length;
		let html = `<div class="row group-header ${isOpen ? 'expanded' : ''}" data-kind="undefinedRoot">
			${V.twisty(true)}${V.rowIcon('error', 'error')}<span class="label">Undefined entries</span>
			<span class="description">${count} key${count === 1 ? '' : 's'} used but never declared</span></div>`;
		if (isOpen) {
			for (const u of model.undefinedKeys) {
				const kOpen = expanded.has('undef:' + u.key);
				html += `<div class="row indent-1 ${kOpen ? 'expanded' : ''}" data-kind="undef" data-key="${V.escapeHtml(u.key)}">
					${V.twisty(true)}${V.rowIcon('question', 'error')}<span class="label">${V.highlight(u.key, re)}</span>
					<span class="count-badge">${u.count}×</span>
					<span class="description">will not compile</span>
					<span class="spacer-flex"></span>
					<span class="actions"><button class="action" data-action="copy" data-key="${V.escapeHtml(u.key)}" title="Copy Entry Key">${V.svg(V.ICON.copy)}</button></span></div>`;
				if (kOpen) {
					html += renderUsages(u.usages, 'undef', u.key, 'indent-2');
				}
			}
		}
		return html;
	}

	// ---- File-primary grouping -------------------------------------------

	/**
	 * @param {WireGlossaryModel} model
	 * @returns {Map<string, FileGroup>}
	 */
	function buildFileMap(model) {
		/** @type {Map<string, FileGroup>} */
		const files = new Map();
		/**
		 * @param {string} scope
		 * @param {string} key
		 * @param {boolean} isUndef
		 * @param {WireGlossaryEntry | undefined} entry
		 * @param {WireGlossaryUsage} usage
		 * @param {number} idx
		 */
		const add = (scope, key, isUndef, entry, usage, idx) => {
			let file = files.get(usage.relPath);
			if (!file) {
				file = { relPath: usage.relPath, count: 0, entries: new Map() };
				files.set(usage.relPath, file);
			}
			file.count++;
			let row = file.entries.get(key);
			if (!row) {
				row = { scope, key, undef: isUndef, entry, items: [] };
				file.entries.set(key, row);
			}
			row.items.push({ usage, idx });
		};
		for (const entry of model.entries) {
			entry.usages.forEach((usage, idx) => add('entry', entry.key, false, entry, usage, idx));
		}
		for (const u of model.undefinedKeys) {
			u.usages.forEach((usage, idx) => add('undef', u.key, true, undefined, usage, idx));
		}
		return files;
	}

	/**
	 * @param {WireGlossaryModel} model
	 * @param {RegExp | null} re
	 * @returns {string}
	 */
	function renderFilePrimary(model, re) {
		const files = [...buildFileMap(model).values()].sort((a, b) => a.relPath.localeCompare(b.relPath));
		if (files.length === 0) {
			return renderEmptyFilePrimary();
		}
		let html = '';
		for (const file of files) {
			const isOpen = expanded.has('file:' + file.relPath);
			html += `<div class="row group-header ${isOpen ? 'expanded' : ''}" data-kind="fileRoot" data-file="${V.escapeHtml(file.relPath)}" title="${V.escapeHtml(file.relPath)}">
				${V.twisty(true)}${V.rowIcon('file')}<span class="label">${V.escapeHtml(file.relPath)}</span>
				<span class="count-badge">${file.count}×</span></div>`;
			if (!isOpen) {
				continue;
			}
			html += state.groupBy === 'file' ? renderFileFlat(file) : renderFileEntries(file, re);
		}
		return html;
	}

	/**
	 * @param {FileGroup} file
	 * @returns {string}
	 */
	function renderFileFlat(file) {
		/** @type {{ usage: WireGlossaryUsage; idx: number; scope: string; key: string }[]} */
		const flat = [];
		for (const row of file.entries.values()) {
			for (const it of row.items) {
				flat.push({ usage: it.usage, idx: it.idx, scope: row.scope, key: row.key });
			}
		}
		flat.sort((a, b) => a.usage.line - b.usage.line || a.usage.character - b.usage.character);
		let html = '';
		for (const it of flat) {
			html += usageRow(it.usage, it.idx, it.scope, it.key, 'indent-1', it.key + ' · line ' + it.usage.displayLine);
		}
		return html;
	}

	/**
	 * @param {FileGroup} file
	 * @param {RegExp | null} re
	 * @returns {string}
	 */
	function renderFileEntries(file, re) {
		let html = '';
		for (const row of file.entries.values()) {
			const sOpen = expanded.has('file:' + file.relPath + '::' + row.key);
			const icon = row.undef ? 'question' : row.entry && (row.entry.kind === 'acronym' || row.entry.kind === 'abbreviation') ? 'acronym' : 'glossary';
			const iconClass = row.undef ? 'error' : '';
			const desc = row.undef ? 'will not compile' : row.entry ? entryDescription(row.entry) : '';
			const defBtn = row.undef
				? ''
				: `<button class="action" data-action="def" data-key="${V.escapeHtml(row.key)}" title="Go to Definition">${V.svg(V.ICON.gotoDef)}</button>`;
			html += `<div class="row indent-1 ${sOpen ? 'expanded' : ''}" data-kind="fileEntry" data-file="${V.escapeHtml(file.relPath)}" data-key="${V.escapeHtml(row.key)}" data-scope="${row.scope}">
				${V.twisty(true)}${V.rowIcon(icon, iconClass)}<span class="label">${V.highlight(row.key, re)}</span>
				<span class="count-badge">${row.items.length}×</span>
				<span class="description">${desc}</span>
				<span class="spacer-flex"></span>
				<span class="actions">${defBtn}<button class="action" data-action="copy" data-key="${V.escapeHtml(row.key)}" title="Copy Entry Key">${V.svg(V.ICON.copy)}</button></span></div>`;
			if (sOpen) {
				for (const it of row.items) {
					html += usageRow(it.usage, it.idx, row.scope, row.key, 'indent-2', 'line ' + it.usage.displayLine);
				}
			}
		}
		return html;
	}

	function renderEmptyFilePrimary() {
		if (state.filter === 'unused') {
			return '<div class="empty">Unused entries appear in no file, so there is nothing to group by file.<br />Switch <b>Group by</b> to <b>Entry</b> to review unused entries.</div>';
		}
		return '<div class="empty">No glossary usages match the current search and filter.</div>';
	}

	// ---- Toolbar sync -----------------------------------------------------

	function syncToolbar() {
		search.sync(state);
		groupBtn.classList.toggle('modified', state.groupBy !== 'entry');
		filterBtn.classList.toggle('modified', state.filter !== 'all');
		sortBtn.classList.toggle('modified', state.sort !== 'count-desc');

		const undef = model ? model.undefinedKeys.length : 0;
		V.syncResultInfo(resultInfo, searchBox, {
			regexError: Boolean(model && model.regexError),
			filtering: Boolean(model && model.filtering),
			text: model
				? `${model.visibleEntries} of ${model.totalEntries} entries` + (undef > 0 ? ` · ${undef} undefined` : '')
				: '',
		});
	}

	function pushState() {
		vscode.postMessage({ type: 'state', state });
	}

	// ---- Interaction ------------------------------------------------------

	/** @param {string} id */
	function toggleExpand(id) {
		if (expanded.has(id)) {
			expanded.delete(id);
		} else {
			expanded.add(id);
		}
		render();
	}

	/** @param {MouseEvent} event */
	function onContentClick(event) {
		// `target` is an `EventTarget`, which has no `closest`; only an `Element`
		// can be one of our rows.
		const target = event.target instanceof Element ? event.target : null;
		const actionEl = target?.closest('[data-action]');
		if (actionEl) {
			event.stopPropagation();
			const key = actionEl.getAttribute('data-key');
			if (actionEl.getAttribute('data-action') === 'copy') {
				vscode.postMessage({ type: 'copyKey', key });
			} else {
				vscode.postMessage({ type: 'goToDefinition', key });
			}
			return;
		}

		const row = target?.closest('[data-kind]');
		if (!row || !model) {
			return;
		}
		const kind = row.getAttribute('data-kind');
		const key = row.getAttribute('data-key');

		if (kind === 'overview') {
			toggleExpand('overview');
		} else if (kind === 'undefinedRoot') {
			toggleExpand('undefinedRoot');
		} else if (kind === 'undef') {
			toggleExpand('undef:' + key);
		} else if (kind === 'entry') {
			if (row.getAttribute('data-expandable') === '1') {
				toggleExpand('entry:' + key);
			} else {
				// Unused entries have no usages to expand; jump to the declaration.
				vscode.postMessage({ type: 'goToDefinition', key });
			}
		} else if (kind === 'fileRoot') {
			toggleExpand('file:' + row.getAttribute('data-file'));
		} else if (kind === 'fileEntry') {
			toggleExpand('file:' + row.getAttribute('data-file') + '::' + key);
		} else if (kind === 'usage' || kind === 'fileGroup') {
			const scope = row.getAttribute('data-scope');
			const idx = Number(row.getAttribute('data-idx'));
			const list = scope === 'undef' ? model.undefinedKeys : model.entries;
			const container = list.find((x) => x.key === key);
			const usage = container && container.usages[idx];
			if (usage) {
				vscode.postMessage({
					type: 'goToLocation',
					location: {
						filePath: usage.filePath,
						line: usage.line,
						character: usage.character,
						endCharacter: usage.endCharacter,
					},
				});
			}
		}
	}

	// ---- Wiring -----------------------------------------------------------

	content.addEventListener('click', onContentClick);

	window.addEventListener('message', (event) => {
		const msg = /** @type {GlossaryUpdateMessage | undefined} */ (event.data);
		if (msg && msg.type === 'update') {
			model = msg.model;
			state = msg.state;
			showOverview = msg.showOverview;
			if (msg.options) {
				options = msg.options;
			}
			render();
		}
	});

	vscode.postMessage({ type: 'ready' });
})();
