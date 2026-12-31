// Webview client for the LaTeX Labels view. Shows what an apply would change in
// the active file, and every label problem across the workspace.
/**
 * @typedef {import("../src/model/webviewProtocol.js").WireLabelModel} WireLabelModel
 * @typedef {import("../src/model/webviewProtocol.js").WireLabelProblem} WireLabelProblem
 * @typedef {import("../src/model/labelViewModel.js").PendingChangeRow} PendingChangeRow
 */
(function () {
	'use strict';
	const vscode = acquireVsCodeApi();
	const V = window.LatexView;

	/** @type {WireLabelModel | null} */
	let model = null;
	/** @type {Set<string>} */
	const collapsed = new Set();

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
	function mustGet(id) {
		const element = document.getElementById(id);
		if (!element) {
			throw new Error(`webview shell is missing #${id}`);
		}
		return element;
	}

	const content = mustGet('content');

	// ---- Rendering --------------------------------------------------------

	function render() {
		if (!model) {
			content.innerHTML = '';
			return;
		}
		content.innerHTML = renderPending(model) + renderProblems(model);
	}

	/**
	 * Section header with a count badge; click toggles the section.
	 *
	 * @param {string} id
	 * @param {string} icon
	 * @param {string} iconClass
	 * @param {string} label
	 * @param {number} count
	 * @param {string} [description]
	 * @returns {string}
	 */
	function sectionHeader(id, icon, iconClass, label, count, description) {
		const open = !collapsed.has(id);
		return `<div class="row group-header ${open ? 'expanded' : ''}" data-kind="section" data-id="${id}">
			${V.twisty(true)}${V.rowIcon(icon, iconClass)}<span class="label">${V.escapeHtml(label)}</span>
			${count > 0 ? `<span class="count-badge">${count}</span>` : ''}
			<span class="description">${description ? V.escapeHtml(description) : ''}</span></div>`;
	}

	/**
	 * @param {WireLabelModel} model
	 * @returns {string}
	 */
	function renderPending(model) {
		const open = !collapsed.has('pending');
		const file = model.activeFile;
		let html = sectionHeader(
			'pending',
			'tag',
			model.pending.length > 0 ? 'warning' : '',
			'Pending label changes',
			model.pending.length,
			file || 'no .tex file active',
		);
		if (!open) {
			return html;
		}

		if (!file) {
			return html + '<div class="empty">Open a <code>.tex</code> file to see the label changes it needs.</div>';
		}
		if (model.pending.length === 0) {
			return (
				html +
				`<div class="empty">Every heading, figure and table in <code>${V.escapeHtml(file)}</code> has an up-to-date label.</div>`
			);
		}

		// Every row names the file it applies to, so the list is never ambiguous.
		for (const change of model.pending) {
			html += pendingRow(change, file);
		}
		html += `<div class="row action-row" data-kind="apply">
			${V.twisty(false)}${V.rowIcon('check')}<span class="label">Apply ${model.pending.length} change${model.pending.length === 1 ? '' : 's'} to ${V.escapeHtml(file)}</span></div>`;
		if (model.mode !== 'manual') {
			html += `<div class="hint">Mode is <b>${V.escapeHtml(model.mode)}</b>; these are applied automatically as you work.</div>`;
		}
		return html;
	}

	/**
	 * @param {PendingChangeRow} change
	 * @param {string} file
	 * @returns {string}
	 */
	function pendingRow(change, file) {
		const verb = change.kind === 'rename' ? 'rename' : change.kind === 'fill' ? 'name empty' : 'add';
		const label =
			change.kind === 'rename' ? `${change.from} → ${change.name}` : `\\label{${change.name}}`;
		const detail =
			(change.command ? `\\${change.command} · ` : '') +
			`${file}:${change.line + 1}` +
			(change.references > 0 ? ` · ${change.references} ref${change.references === 1 ? '' : 's'}` : '');
		return `<div class="row indent-1" data-kind="pending" title="${V.escapeHtml(verb + ' ' + label + ' in ' + detail)}">
			${V.twisty(false)}${V.rowIcon(change.kind === 'rename' ? 'references' : 'tag')}
			<span class="verb">${verb}</span>
			<span class="label mono">${V.escapeHtml(label)}</span>
			<span class="description">${V.escapeHtml(detail)}</span></div>`;
	}

	/**
	 * @param {WireLabelModel} model
	 * @returns {string}
	 */
	function renderProblems(model) {
		const open = !collapsed.has('problems');
		const dangling = model.problems.filter((p) => p.kind === 'dangling');
		const duplicates = model.problems.filter((p) => p.kind === 'duplicate');

		let html = sectionHeader(
			'problems',
			model.problems.length > 0 ? 'warning' : 'check',
			model.problems.length > 0 ? 'warning' : '',
			'Problems',
			model.problems.length,
			model.problems.length > 0
				? `${dangling.length} unresolved · ${duplicates.length} duplicate`
				: 'across the whole workspace',
		);
		if (!open) {
			return html;
		}
		if (model.problems.length === 0) {
			return html + '<div class="empty">Every reference resolves, and no label is defined twice.</div>';
		}

		for (const problem of model.problems) {
			html += problemRow(problem);
		}
		return html;
	}

	/**
	 * @param {WireLabelProblem} problem
	 * @returns {string}
	 */
	function problemRow(problem) {
		const isDangling = problem.kind === 'dangling';
		const label = isDangling ? `\\ref{${problem.name}}` : `\\label{${problem.name}}`;
		const description = isDangling
			? (problem.recoverable ? 'no matching label — restorable' : 'no matching label')
			: `also at ${problem.others.join(', ')}`;
		const tooltip = isDangling
			? `Nothing defines "${problem.name}". LaTeX will typeset this reference as "??".` +
				(problem.recoverable
					? ' This extension generated that label, so restoring the commented-out or deleted source repairs the link.'
					: '')
			: `"${problem.name}" is defined more than once; LaTeX resolves references to whichever it reads last.`;

		return `<div class="row indent-1" data-kind="problem" data-file="${V.escapeHtml(problem.filePath)}" data-line="${problem.line}" data-char="${problem.character}" data-end="${problem.endCharacter}" title="${V.escapeHtml(tooltip)}">
			${V.twisty(false)}${V.rowIcon(isDangling ? 'question' : 'error', isDangling ? 'warning' : 'error')}
			<span class="label mono">${V.escapeHtml(label)}</span>
			<span class="description">${V.escapeHtml(problem.relPath)}:${problem.displayLine} · ${V.escapeHtml(description)}</span></div>`;
	}

	// ---- Interaction ------------------------------------------------------

	content.addEventListener('click', (event) => {
		const target = event.target instanceof Element ? event.target : null;
		const row = target?.closest('[data-kind]');
		if (!row) {
			return;
		}
		const kind = row.getAttribute('data-kind');

		if (kind === 'section') {
			const id = row.getAttribute('data-id') ?? '';
			if (collapsed.has(id)) {
				collapsed.delete(id);
			} else {
				collapsed.add(id);
			}
			render();
		} else if (kind === 'apply') {
			vscode.postMessage({ type: 'apply' });
		} else if (kind === 'problem') {
			vscode.postMessage({
				type: 'goToLocation',
				location: {
					filePath: row.getAttribute('data-file') ?? '',
					line: Number(row.getAttribute('data-line')),
					character: Number(row.getAttribute('data-char')),
					endCharacter: Number(row.getAttribute('data-end')),
				},
			});
		}
	});

	window.addEventListener('message', (event) => {
		const msg = /** @type {import("../src/model/webviewProtocol.js").LabelUpdateMessage | undefined} */ (
			event.data
		);
		if (msg && msg.type === 'update') {
			model = msg.model;
			render();
		}
	});

	vscode.postMessage({ type: 'ready' });
})();
