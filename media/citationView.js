// Webview client for the LaTeX Citations view. Renders the model pushed from the
// extension and posts UI-state changes and navigation requests back. All search /
// filter / sort *decisions* are made in the extension (model/viewModel.ts); this
// file only reflects them and draws the list.
//
// The toolbar, menus, icons and search highlighting come from viewCommon.js,
// which the Glossary view shares.
/**
 * @typedef {import("../src/model/webviewProtocol.js").WireUiState} WireUiState
 * @typedef {import("../src/model/webviewProtocol.js").WireUiStateMenuKey} WireUiStateMenuKey
 * @typedef {import("../src/model/webviewProtocol.js").WireMenuOptions} WireMenuOptions
 * @typedef {import("../src/model/webviewProtocol.js").WireCitation} WireCitation
 * @typedef {import("../src/model/webviewProtocol.js").WireCitationEntry} WireCitationEntry
 * @typedef {import("../src/model/webviewProtocol.js").WireCitationModel} WireCitationModel
 * @typedef {import("../src/model/webviewProtocol.js").CitationUpdateMessage} CitationUpdateMessage
 *
 * One occurrence with the index it holds in its source's list, which is what
 * navigation resolves through.
 * @typedef {{ occ: WireCitation; idx: number }} FileItem
 *
 * One source as it appears under a file in the file-primary outline.
 * @typedef {{ scope: string; key: string; undef: boolean; title: string | undefined; items: FileItem[] }} FileSource
 *
 * @typedef {{ relPath: string; count: number; sources: Map<string, FileSource> }} FileGroup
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
		groupBy: 'source',
	};
	/** @type {WireCitationModel | null} */
	let model = null;
	let showOverview = true;
	// Expansion survives re-renders (typing, live index updates) within a session.
	/** @type {Set<string>} */
	const expanded = new Set();

	// Group/filter/sort options are supplied by the extension (model/viewOptions)
	// in each update message, so labels and ids live in exactly one place.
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
		if (!model.hasBibliography) {
			content.innerHTML =
				'<div class="empty">No BibTeX entries found yet.<br />Open a workspace containing <code>.bib</code> and <code>.tex</code> files to see your citation usage here.</div>';
			return;
		}

		const re = V.highlightRegex(state);
		/** @type {string[]} */
		const html = [];

		// Overview — hidden while a search / filter is narrowing the list.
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
				html.push('<div class="empty">No citations match the current search and filter.</div>');
			}
		}

		content.innerHTML = html.join('');
	}

	/** True when files sit at the top of the tree (level 1 = file). */
	function isFilePrimary() {
		return state.groupBy === 'file' || state.groupBy === 'file-source';
	}

	/**
	 * @param {WireCitationModel} model
	 * @returns {string}
	 */
	function renderOverview(model) {
		const s = model.stats;
		const isOpen = expanded.has('overview');
		let html = `<div class="row group-header ${isOpen ? 'expanded' : ''}" data-kind="overview">
			${V.twisty(true)}${V.rowIcon('graph')}<span class="label">Overview</span>
			<span class="description">${s.totalSources} sources · ${s.totalCitations} citations</span></div>`;
		if (isOpen) {
			/** @type {[string, number, string][]} */
			const lines = [
				['Total sources', s.totalSources, 'references'],
				['Used', s.usedSources, 'references'],
				['Unused', s.unusedSources, 'warning'],
				['Total citations', s.totalCitations, 'references'],
			];
			for (const [label, value, icon] of lines) {
				html += `<div class="row indent-1">${V.twisty(false)}${V.rowIcon(icon)}<span class="label">${label}</span><span class="spacer-flex"></span><span class="count-badge">${value}</span></div>`;
			}
		}
		return html;
	}

	/**
	 * @param {WireCitationEntry} entry
	 * @param {RegExp | null} re
	 * @returns {string}
	 */
	function renderEntry(entry, re) {
		const id = 'entry:' + entry.key;
		const isOpen = entry.used && expanded.has(id);
		const desc = entry.used
			? entry.title
				? '· ' + V.escapeHtml(entry.title)
				: ''
			: 'unused' + (entry.title ? ' · ' + V.escapeHtml(entry.title) : '');
		const iconName = entry.used ? 'references' : 'warning';
		const iconClass = entry.used ? '' : 'warning';
		const badge = entry.used ? `<span class="count-badge">${entry.count}×</span>` : '';

		let html = `<div class="row ${isOpen ? 'expanded' : ''}" data-kind="entry" data-key="${V.escapeHtml(entry.key)}" data-used="${entry.used ? '1' : '0'}" title="${V.escapeHtml(entryTooltip(entry))}">
			${V.twisty(entry.used)}${V.rowIcon(iconName, iconClass)}
			<span class="label">${V.highlight(entry.key, re)}</span>
			${badge}
			<span class="description">${desc}</span>
			<span class="spacer-flex"></span>
			<span class="actions">
				<button class="action" data-action="def" data-key="${V.escapeHtml(entry.key)}" title="Go to Bib Definition">${V.svg(V.ICON.gotoDef)}</button>
				<button class="action" data-action="copy" data-key="${V.escapeHtml(entry.key)}" title="Copy Citation Key">${V.svg(V.ICON.copy)}</button>
			</span></div>`;

		if (isOpen) {
			html += renderOccurrences(entry.occurrences, re, 'entry', entry.key, 'indent-1');
		}
		return html;
	}

	/**
	 * @param {WireCitationEntry} entry
	 * @returns {string}
	 */
	function entryTooltip(entry) {
		const parts = [entry.key];
		if (entry.author) {
			parts.push(entry.author);
		}
		if (entry.year !== undefined && entry.year !== null) {
			parts.push(String(entry.year));
		}
		parts.push(entry.used ? entry.count + ' citation' + (entry.count === 1 ? '' : 's') : 'Unused');
		return parts.join(' · ');
	}

	/**
	 * @param {WireCitationModel} model
	 * @param {RegExp | null} re
	 * @returns {string}
	 */
	function renderUndefinedSection(model, re) {
		const isOpen = expanded.has('undefinedRoot');
		const count = model.undefinedKeys.length;
		let html = `<div class="row group-header ${isOpen ? 'expanded' : ''}" data-kind="undefinedRoot">
			${V.twisty(true)}${V.rowIcon('error', 'error')}<span class="label">Undefined citations</span>
			<span class="description">${count} key${count === 1 ? '' : 's'} not in any .bib</span></div>`;
		if (isOpen) {
			for (const u of model.undefinedKeys) {
				const kOpen = expanded.has('undef:' + u.key);
				html += `<div class="row indent-1 ${kOpen ? 'expanded' : ''}" data-kind="undef" data-key="${V.escapeHtml(u.key)}">
					${V.twisty(true)}${V.rowIcon('question')}<span class="label">${V.highlight(u.key, re)}</span>
					<span class="count-badge">${u.count}×</span>
					<span class="description">missing entry</span>
					<span class="spacer-flex"></span>
					<span class="actions"><button class="action" data-action="copy" data-key="${V.escapeHtml(u.key)}" title="Copy Citation Key">${V.svg(V.ICON.copy)}</button></span></div>`;
				if (kOpen) {
					html += renderOccurrences(u.occurrences, re, 'undef', u.key, 'indent-2');
				}
			}
		}
		return html;
	}

	/**
	 * @param {readonly WireCitation[]} occurrences
	 * @param {RegExp | null} re
	 * @param {string} scope
	 * @param {string} key
	 * @param {string} indentClass
	 * @returns {string}
	 */
	function renderOccurrences(occurrences, re, scope, key, indentClass) {
		if (state.groupBy === 'source-file') {
			return renderOccurrencesByFile(occurrences, scope, key, indentClass);
		}
		let html = '';
		occurrences.forEach((occ, idx) => {
			html += occurrenceRow(occ, idx, scope, key, indentClass, occ.relPath + ':' + occ.displayLine);
		});
		return html;
	}

	/**
	 * One occurrence row. `label` is the text shown before the line preview.
	 *
	 * @param {WireCitation} occ
	 * @param {number} idx
	 * @param {string} scope
	 * @param {string} key
	 * @param {string} indentClass
	 * @param {string} label
	 * @returns {string}
	 */
	function occurrenceRow(occ, idx, scope, key, indentClass, label) {
		return `<div class="row ${indentClass}" data-kind="occ" data-scope="${scope}" data-key="${V.escapeHtml(key)}" data-idx="${idx}" title="\\${V.escapeHtml(occ.command)} in ${V.escapeHtml(occ.relPath)} (line ${occ.displayLine})">
			${V.twisty(false)}${V.rowIcon('file')}
			<span class="label">${V.escapeHtml(label)}</span>
			<span class="description">${V.escapeHtml(occ.lineText)}</span></div>`;
	}

	/**
	 * Group a source's occurrences under one header per `.tex` file. Each header
	 * carries the first occurrence's index so clicking it jumps into that file;
	 * the occurrence rows keep their original index for navigation.
	 */
	/**
	 * @param {readonly WireCitation[]} occurrences
	 * @param {string} scope
	 * @param {string} key
	 * @param {string} indentClass
	 * @returns {string}
	 */
	function renderOccurrencesByFile(occurrences, scope, key, indentClass) {
		/** @type {Map<string, FileItem[]>} */
		const groups = new Map();
		occurrences.forEach((occ, idx) => {
			let group = groups.get(occ.relPath);
			if (!group) {
				group = [];
				groups.set(occ.relPath, group);
			}
			group.push({ occ, idx });
		});

		const childIndent = indentClass === 'indent-2' ? 'indent-3' : 'indent-2';
		let html = '';
		for (const [relPath, items] of groups) {
			html += `<div class="row ${indentClass} file-group" data-kind="fileGroup" data-scope="${scope}" data-key="${V.escapeHtml(key)}" data-idx="${items[0].idx}" title="${V.escapeHtml(relPath)} · ${items.length} occurrence${items.length === 1 ? '' : 's'}">
				${V.twisty(false)}${V.rowIcon('file')}
				<span class="label">${V.escapeHtml(relPath)}</span>
				<span class="count-badge">${items.length}×</span></div>`;
			for (const { occ, idx } of items) {
				html += occurrenceRow(occ, idx, scope, key, childIndent, 'line ' + occ.displayLine);
			}
		}
		return html;
	}

	// ---- File-primary grouping (level 1 = file) ---------------------------

	/**
	 * Pivot every visible occurrence into a map keyed by `.tex` file. Each source
	 * under a file keeps its scope (`entry` / `undef`) and the original indices of
	 * its occurrences, so navigation still resolves through the posted model.
	 * Iterating `model.entries` (already sorted by the extension) and then the
	 * undefined keys means sources appear under each file in the chosen sort order.
	 */
	/**
	 * @param {WireCitationModel} model
	 * @returns {Map<string, FileGroup>}
	 */
	function buildFileMap(model) {
		/** @type {Map<string, FileGroup>} */
		const files = new Map();
		/**
		 * @param {string} scope
		 * @param {string} key
		 * @param {boolean} isUndef
		 * @param {string | undefined} title
		 * @param {WireCitation} occ
		 * @param {number} idx
		 */
		const add = (scope, key, isUndef, title, occ, idx) => {
			let file = files.get(occ.relPath);
			if (!file) {
				file = { relPath: occ.relPath, count: 0, sources: new Map() };
				files.set(occ.relPath, file);
			}
			file.count++;
			let source = file.sources.get(key);
			if (!source) {
				source = { scope, key, undef: isUndef, title, items: [] };
				file.sources.set(key, source);
			}
			source.items.push({ occ, idx });
		};
		for (const entry of model.entries) {
			entry.occurrences.forEach((occ, idx) => add('entry', entry.key, false, entry.title, occ, idx));
		}
		for (const u of model.undefinedKeys) {
			u.occurrences.forEach((occ, idx) => add('undef', u.key, true, undefined, occ, idx));
		}
		return files;
	}

	/**
	 * @param {WireCitationModel} model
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
			html += state.groupBy === 'file' ? renderFileFlat(file) : renderFileSources(file, re);
		}
		return html;
	}

	/**
	 * `File` mode: every occurrence in the file, line-ordered, tagged with its key.
	 *
	 * @param {FileGroup} file
	 * @returns {string}
	 */
	function renderFileFlat(file) {
		/** @type {{ occ: WireCitation; idx: number; scope: string; key: string }[]} */
		const flat = [];
		for (const source of file.sources.values()) {
			for (const it of source.items) {
				flat.push({ occ: it.occ, idx: it.idx, scope: source.scope, key: source.key });
			}
		}
		flat.sort((a, b) => a.occ.line - b.occ.line || a.occ.character - b.occ.character);
		let html = '';
		for (const it of flat) {
			html += occurrenceRow(it.occ, it.idx, it.scope, it.key, 'indent-1', it.key + ' · line ' + it.occ.displayLine);
		}
		return html;
	}

	/**
	 * `File → Source` mode: the sources cited in the file, each expandable.
	 *
	 * @param {FileGroup} file
	 * @param {RegExp | null} re
	 * @returns {string}
	 */
	function renderFileSources(file, re) {
		let html = '';
		for (const source of file.sources.values()) {
			const sOpen = expanded.has('file:' + file.relPath + '::' + source.key);
			const iconName = source.undef ? 'question' : 'references';
			const iconClass = source.undef ? 'warning' : '';
			const desc = source.undef ? 'missing entry' : source.title ? '· ' + V.escapeHtml(source.title) : '';
			const defBtn = source.undef
				? ''
				: `<button class="action" data-action="def" data-key="${V.escapeHtml(source.key)}" title="Go to Bib Definition">${V.svg(V.ICON.gotoDef)}</button>`;
			html += `<div class="row indent-1 ${sOpen ? 'expanded' : ''}" data-kind="fileSource" data-file="${V.escapeHtml(file.relPath)}" data-key="${V.escapeHtml(source.key)}" data-scope="${source.scope}">
				${V.twisty(true)}${V.rowIcon(iconName, iconClass)}<span class="label">${V.highlight(source.key, re)}</span>
				<span class="count-badge">${source.items.length}×</span>
				<span class="description">${desc}</span>
				<span class="spacer-flex"></span>
				<span class="actions">${defBtn}<button class="action" data-action="copy" data-key="${V.escapeHtml(source.key)}" title="Copy Citation Key">${V.svg(V.ICON.copy)}</button></span></div>`;
			if (sOpen) {
				for (const it of source.items) {
					html += occurrenceRow(it.occ, it.idx, source.scope, source.key, 'indent-2', 'line ' + it.occ.displayLine);
				}
			}
		}
		return html;
	}

	/** The only empty file-primary view is `Unused only`, which has no locations. */
	function renderEmptyFilePrimary() {
		if (state.filter === 'unused') {
			return '<div class="empty">Unused sources are cited in no file, so there is nothing to group by file.<br />Switch <b>Group by</b> to <b>Source</b> to review unused entries.</div>';
		}
		return '<div class="empty">No citations match the current search and filter.</div>';
	}

	// ---- Toolbar sync -----------------------------------------------------

	function syncToolbar() {
		search.sync(state);
		groupBtn.classList.toggle('modified', state.groupBy !== 'source');
		filterBtn.classList.toggle('modified', state.filter !== 'all');
		sortBtn.classList.toggle('modified', state.sort !== 'count-desc');

		const undef = model ? model.undefinedKeys.length : 0;
		V.syncResultInfo(resultInfo, searchBox, {
			regexError: Boolean(model && model.regexError),
			filtering: Boolean(model && model.filtering),
			text: model
				? `${model.visibleSources} of ${model.totalSources} sources` + (undef > 0 ? ` · ${undef} undefined` : '')
				: '',
		});
	}

	// ---- State plumbing ---------------------------------------------------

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
				vscode.postMessage({ type: 'goToBibDefinition', key });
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
			if (row.getAttribute('data-used') === '1') {
				toggleExpand('entry:' + key);
			} else {
				// Unused entries have no occurrences; jump to the .bib definition.
				vscode.postMessage({ type: 'goToBibDefinition', key });
			}
		} else if (kind === 'fileRoot') {
			toggleExpand('file:' + row.getAttribute('data-file'));
		} else if (kind === 'fileSource') {
			toggleExpand('file:' + row.getAttribute('data-file') + '::' + key);
		} else if (kind === 'occ' || kind === 'fileGroup') {
			// A file-group header carries the index of its first occurrence, so
			// clicking it opens that file at the first citation.
			const scope = row.getAttribute('data-scope');
			const idx = Number(row.getAttribute('data-idx'));
			const list = scope === 'undef' ? model.undefinedKeys : model.entries;
			const container = list.find((x) => x.key === key);
			const occ = container && container.occurrences[idx];
			if (occ) {
				vscode.postMessage({ type: 'goToUsage', citation: stripWire(occ) });
			}
		}
	}

	/**
	 * Send back only the raw Citation fields the extension needs to navigate.
	 *
	 * @param {WireCitation} occ
	 * @returns {import("../src/model/types.js").Citation}
	 */
	function stripWire(occ) {
		return {
			key: occ.key,
			command: occ.command,
			filePath: occ.filePath,
			line: occ.line,
			character: occ.character,
			endCharacter: occ.endCharacter,
			lineText: occ.lineText,
		};
	}

	// ---- Wiring -----------------------------------------------------------

	content.addEventListener('click', onContentClick);

	window.addEventListener('message', (event) => {
		const msg = /** @type {CitationUpdateMessage | undefined} */ (event.data);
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

	// Tell the extension we're ready to receive the first model.
	vscode.postMessage({ type: 'ready' });
})();
