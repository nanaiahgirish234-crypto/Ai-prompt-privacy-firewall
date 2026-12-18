'use strict';

const assert = require('assert');
const V = require('../responseView');

// Minimal DOM mock so tests run with zero external dependencies
function createMockDom() {
  class MockNode {
    constructor(nodeType, ownerDocument) {
      this.nodeType = nodeType;
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.childNodes = [];
    }
    get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
    appendChild(child) {
      if (child.nodeType === 11) {
        for (const c of [...child.childNodes]) this.appendChild(c);
        return child;
      }
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    replaceChild(newChild, oldChild) {
      const idx = this.childNodes.indexOf(oldChild);
      if (idx === -1) throw new Error('Child not found');
      oldChild.parentNode = null;
      if (newChild.nodeType === 11) {
        const list = [...newChild.childNodes];
        list.forEach(n => { n.parentNode = this; });
        this.childNodes.splice(idx, 1, ...list);
      } else {
        newChild.parentNode = this;
        this.childNodes.splice(idx, 1, newChild);
      }
      return oldChild;
    }
  }

  class MockText extends MockNode {
    constructor(val, doc) { super(3, doc); this.nodeValue = val; }
  }

  class MockFrag extends MockNode {
    constructor(doc) { super(11, doc); }
  }

  class MockElement extends MockNode {
    constructor(tag, doc) {
      super(1, doc);
      this.tagName = tag.toUpperCase();
      this.attrs = {};
      this.className = '';
      this.style = {};
      this.listeners = {};
      this._textContent = '';
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    click() {
      for (const fn of (this.listeners.click || [])) {
        fn({ preventDefault() {}, stopPropagation() {} });
      }
    }
    get textContent() {
      if (this.childNodes.length === 0) return this._textContent;
      return this.childNodes.map(c => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
    }
    set textContent(v) { this.childNodes = []; this._textContent = String(v); }
    matches(selector) {
      const parts = selector.split(',').map(s => s.trim());
      return parts.some(sel => {
        if (sel === '.markdown') return this.className.split(/\s+/).includes('markdown');
        if (sel === '.ppf-sensitive-value') return this.className.split(/\s+/).includes('ppf-sensitive-value');
        if (sel === '#ppf-universal-host') return this.attrs.id === 'ppf-universal-host';
        if (sel === 'textarea') return this.tagName === 'TEXTAREA';
        return false;
      });
    }
  }

  const doc = {
    createElement: (tag) => new MockElement(tag, doc),
    createTextNode: (txt) => new MockText(txt, doc),
    createDocumentFragment: () => new MockFrag(doc)
  };
  return { doc, MockElement };
}

module.exports = async function run() {
  const { doc } = createMockDom();

  const assistantDiv = doc.createElement('div');
  assistantDiv.className = 'markdown';
  const textNode = doc.createTextNode('Call [PPF_PHONE_1_AB12] and use key [PPF_API_TOKEN_1_AB12].');
  assistantDiv.appendChild(textNode);

  assert.strictEqual(V.isAssistantTextNode(textNode), true, 'Text node inside .markdown must be recognized');

  const composer = doc.createElement('textarea');
  const composerText = doc.createTextNode('[PPF_PHONE_1_AB12]');
  composer.appendChild(composerText);
  assert.strictEqual(V.isAssistantTextNode(composerText), false, 'Text node inside textarea must be ignored');

  const mappings = [
    { placeholder: '[PPF_PHONE_1_AB12]', original: '9876543210', category: 'Phone Number', isCredential: false },
    { placeholder: '[PPF_API_TOKEN_1_AB12]', original: 'sk-secret-9999', category: 'API Key / Token', isCredential: true }
  ];

  // Auto-restore personal details while keeping credentials masked
  const count = V.renderMaskedResponseNode(textNode, mappings, { autoRestorePersonal: true });
  assert.strictEqual(count, 2, 'Expected 2 placeholders rendered');

  const chips = assistantDiv.childNodes.filter(n => n.nodeType === 1);
  assert.strictEqual(chips.length, 2);

  // First chip (personal): auto-revealed, button says Hide
  const personalVal = chips[0].childNodes[0];
  const personalBtn = chips[0].childNodes[1];
  assert.strictEqual(personalVal.textContent, '9876543210');
  assert.strictEqual(personalBtn.textContent, 'Hide');

  // Second chip (credential): still masked, button says Reveal
  const credVal = chips[1].childNodes[0];
  const credBtn = chips[1].childNodes[1];
  assert.notStrictEqual(credVal.textContent, 'sk-secret-9999');
  assert.strictEqual(credBtn.textContent, 'Reveal');

  // Toggle credential reveal -> hide
  credBtn.click();
  assert.strictEqual(credVal.textContent, 'sk-secret-9999');
  assert.strictEqual(credBtn.textContent, 'Hide');
  credBtn.click();
  assert.notStrictEqual(credVal.textContent, 'sk-secret-9999');
  assert.strictEqual(credBtn.textContent, 'Reveal');
};