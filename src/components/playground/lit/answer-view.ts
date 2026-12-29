import {html, type PropertyValues} from 'lit';
import {customElement, property, state} from 'lit/decorators.js';
import {unsafeHTML} from 'lit/directives/unsafe-html.js';
import {LightElement} from './base';
import {parseAnswer, sanitizeMarkdown} from './rendering';
import {appendText} from './streamPace';
import {openHTMLPreview} from './html-preview';

@customElement('spark-answer-view')
export class AnswerView extends LightElement {
  @property() declare content: string;
  @property() declare viewKey: string;
  @property({type: Boolean}) declare streaming: boolean;
  @property({type: Boolean}) declare plain: boolean;
  @state() private declare markup: string;
  @state() private declare documents: string[];
  /** Characters of `content` already appended while this reply is streaming. */
  private painted = 0;

  constructor() {
    super();
    this.content = '';
    this.viewKey = '';
    this.streaming = false;
    this.plain = false;
    this.markup = '';
    this.documents = [];
  }

  protected willUpdate(changed: PropertyValues) {
    if (changed.has('viewKey')) this.painted = 0;
    // While tokens are arriving, updated() appends the new slice. Markdown runs once, when the reply finishes.
    if (this.streaming) return;
    if (changed.has('content') || changed.has('streaming') || changed.has('viewKey') || changed.has('plain') && !this.plain) this.refresh();
  }
  protected updated(changed: PropertyValues) {
    if (this.streaming) {
      this.appendStream();
      this.dispatchEvent(new CustomEvent('answer-rendered', {bubbles: true}));
      return;
    }
    if (changed.has('documents') || changed.has('viewKey')) this.dispatchEvent(new CustomEvent('answer-capabilities', {bubbles: true, detail: {viewKey: this.viewKey, documents: this.documents.length}}));
    if (changed.has('markup') || changed.has('plain') || this.plain && changed.has('content')) this.dispatchEvent(new CustomEvent('answer-rendered', {bubbles: true}));
  }
  private appendStream() {
    // An empty bound content means the parent is appending through paint().
    // Writing it here would replace the text the parent already added.
    if (!this.content) return;
    this.paint(this.content);
  }
  /** Append the unseen suffix of the reply. Does not re-render the element. */
  paint(next: string) {
    const host = this.querySelector('.stream-text');
    if (!host) return;
    this.painted = appendText(host, this.painted, next);
  }
  private refresh() {
    const result = parseAnswer(this.content);
    this.markup = this.plain ? '' : sanitizeMarkdown(result.markdown);
    this.documents = result.documents;
  }
  disconnectedCallback() {super.disconnectedCallback();}
  preview(index = 0) {
    const source = this.documents[index]; if (this.streaming || !source) return;
    openHTMLPreview(source);
  }
  render() {
    if (this.streaming) return html`<div class="message-content stream-text"></div>`;
    return html`<div class="message-content ${this.plain ? '' : 'markdown-content'}">${this.plain ? this.content : unsafeHTML(this.markup)}</div>`;
  }
}
