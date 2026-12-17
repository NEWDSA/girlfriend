import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, dropCursor, rectangularSelection, crosshairCursor } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting, defaultHighlightStyle, HighlightStyle } from '@codemirror/language';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { javascript } from '@codemirror/lang-javascript';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { java } from '@codemirror/lang-java';
import { xml } from '@codemirror/lang-xml';
import { sql } from '@codemirror/lang-sql';
import { StreamLanguage } from '@codemirror/language';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { go } from '@codemirror/legacy-modes/mode/go';
import { rust } from '@codemirror/legacy-modes/mode/rust';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { groovy } from '@codemirror/legacy-modes/mode/groovy';
import { clike } from '@codemirror/legacy-modes/mode/clike';
import { tags } from '@lezer/highlight';

const warmHighlight = HighlightStyle.define([
  { tag: [tags.comment, tags.blockComment], color: '#9a8b80', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.modifier, tags.controlKeyword], color: '#9a526b' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: '#5f7d55' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#a36936' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#805fa8' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: '#397b83' },
  { tag: [tags.propertyName, tags.attributeName], color: '#8a623d' },
  { tag: [tags.variableName, tags.definition(tags.variableName)], color: '#403a36' },
  { tag: [tags.operator, tags.punctuation], color: '#6d625b' },
  { tag: [tags.tagName], color: '#a34f58' },
  { tag: [tags.angleBracket], color: '#8d7b6e' },
  { tag: tags.link, color: '#477b91', textDecoration: 'underline' },
]);

const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '12.5px',
    color: '#3f3935',
    backgroundColor: '#fffdf9',
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'Cascadia Code, Consolas, "SFMono-Regular", "Microsoft YaHei UI", monospace',
    lineHeight: '1.65',
  },
  '.cm-content': { padding: '10px 0 28px', caretColor: '#b8755d' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#b8755d' },
  '&.cm-focused': { outline: 'none' },
  '.cm-gutters': {
    backgroundColor: '#faf5ee', color: '#b3a498', border: 'none',
    borderRight: '1px solid #eee4d9', paddingLeft: '4px',
  },
  '.cm-activeLineGutter': { backgroundColor: '#f4e8dc', color: '#795947' },
  '.cm-activeLine': { backgroundColor: 'rgba(214, 166, 132, .08)' },
  '.cm-selectionBackground, ::selection': { backgroundColor: 'rgba(190, 126, 96, .20) !important' },
  '&.cm-focused .cm-selectionBackground': { backgroundColor: 'rgba(190, 126, 96, .26) !important' },
  '.cm-matchingBracket': { backgroundColor: 'rgba(126, 160, 133, .20)', outline: '1px solid rgba(95,125,85,.25)' },
  '.cm-searchMatch': { backgroundColor: '#f4df9f', outline: '1px solid #e2c66d' },
  '.cm-searchMatch-selected': { backgroundColor: '#f3bd7d' },
  '.cm-panels': { backgroundColor: '#fbf5ed', color: '#4d423b', borderBottom: '1px solid #e8dccf' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid #e8dccf' },
  '.cm-search': { padding: '7px 9px', fontFamily: '"Microsoft YaHei UI", sans-serif' },
  '.cm-search input, .cm-search button, .cm-search select': {
    fontSize: '12px', borderRadius: '6px', border: '1px solid #ddcfc1',
    background: '#fffdf9', color: '#4d423b', padding: '3px 7px',
  },
  '.cm-search input': { width: '190px' },
  '.cm-search button': { cursor: 'pointer' },
  '.cm-tooltip': { backgroundColor: '#fffaf3', border: '1px solid #e2d5c8', borderRadius: '8px' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: '#ead9c9', color: '#3f352f' },
  '.cm-foldPlaceholder': { backgroundColor: '#f1e5d8', border: 'none', color: '#98745d', borderRadius: '4px' },
});

function legacy(mode) {
  return StreamLanguage.define(mode);
}

export function languageExtension(language) {
  switch (String(language || 'text').toLowerCase()) {
    case 'javascript': return javascript({ jsx: true, typescript: false });
    case 'jsx': return javascript({ jsx: true });
    case 'typescript': return javascript({ jsx: false, typescript: true });
    case 'tsx': return javascript({ jsx: true, typescript: true });
    case 'html': return html({ matchClosingTags: true, autoCloseTags: true });
    case 'xml': return xml();
    case 'css': return css();
    case 'json': return json();
    case 'markdown': return markdown();
    case 'python': return python();
    case 'java': return java();
    case 'sql': return sql();
    case 'yaml': return legacy(yaml);
    case 'shell': return legacy(shell);
    case 'powershell': return legacy(powerShell);
    case 'groovy': return legacy(groovy);
    case 'go': return legacy(go);
    case 'rust': return legacy(rust);
    case 'c': return legacy(clike);
    case 'cpp': return legacy(clike);
    case 'csharp': return legacy(clike);
    case 'kotlin': return legacy(clike);
    default: return [];
  }
}

export class CodeEditor {
  constructor(parent, options = {}) {
    this.parent = parent;
    this.language = options.language || 'text';
    this.onSave = options.onSave || (() => {});
    this.onChange = options.onChange || (() => {});
    this.languageCompartment = new Compartment();
    const saveKeymap = keymap.of([{
      key: 'Mod-s',
      preventDefault: true,
      run: () => { this.onSave(); return true; },
    }]);
    const state = EditorState.create({
      doc: String(options.value == null ? '' : options.value),
      extensions: [
        lineNumbers(), highlightActiveLineGutter(), highlightActiveLine(),
        foldGutter(), drawSelection(), dropCursor(), rectangularSelection(), crosshairCursor(),
        indentOnInput(), bracketMatching(), history(), highlightSelectionMatches(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        syntaxHighlighting(warmHighlight),
        editorTheme,
        this.languageCompartment.of(languageExtension(this.language)),
        keymap.of([...defaultKeymap, ...historyKeymap, ...foldKeymap, ...searchKeymap, indentWithTab]),
        saveKeymap,
        EditorView.updateListener.of(update => {
          if (update.docChanged) this.onChange(update.state.doc.toString());
        }),
      ],
    });
    this.view = new EditorView({ state, parent });
  }

  get value() { return this.view.state.doc.toString(); }

  setValue(value) {
    const text = String(value == null ? '' : value);
    this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: text } });
  }

  setLanguage(language) {
    this.language = language;
    this.view.dispatch({ effects: this.languageCompartment.reconfigure(languageExtension(language)) });
  }

  revealLine(line = 1, column = 1) {
    const doc = this.view.state.doc;
    const lineNumber = Math.max(1, Math.min(doc.lines, Number(line) || 1));
    const info = doc.line(lineNumber);
    const offset = Math.max(0, Math.min(info.length, (Number(column) || 1) - 1));
    const pos = info.from + offset;
    this.view.dispatch({
      selection: { anchor: pos },
      effects: [EditorView.scrollIntoView(pos, { y: 'center' })],
    });
    this.view.focus();
  }

  focus() { this.view.focus(); }

  destroy() {
    try { this.view.destroy(); } catch {}
  }
}
