// SPDX-License-Identifier: GPL-3.0-only
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./benchmark/migration-modules.cjs");

test("card field preview sanitizes host HTML before filtering offline content, without changing the source field", async () => {
    const original = "<b>Bahnhof</b><br><img alt='Station' src='station.jpg'>";
    const removed = [];
    const changedText = [];
    function element(localName, properties = {}) {
        const attrs = new Map(Object.entries(properties));
        return {
            localName,
            get attributes() { return Array.from(attrs, ([name, value]) => ({ name, value })); },
            setAttribute(name, value) { attrs.set(name, value); },
            hasAttribute(name) { return attrs.has(name); },
            get alt() { return attrs.get("alt"); },
            remove() { removed.push(localName); },
            removeAttribute(name) { attrs.delete(name); },
            append(text) { changedText.push(text); },
            replaceWith(text) { changedText.push(text); },
        };
    }
    const bold = element("b", { class: "emphasis" });
    const image = element("img", { alt: "Station", src: "station.jpg" });
    const dataImage = element("img", { src: "data:image/png;base64,iVBORw==" });
    const link = element("a", { href: "https://example.invalid/", title: "City" });
    const br = element("br");
    const all = [bold, image, dataImage, link, br, element("input")];
    let sanitized = 0;
    // This fragment stands in for the host sanitizer. The additional allowlist belongs to Rudonium.
    const fragment = {
        querySelectorAll(selector) {
            if (selector === "*") return all;
            if (selector === "img") return [image, dataImage];
            return selector === "br" ? [br] : [];
        },
        get textContent() { return "Bahnhof" + changedText.join(""); },
    };
    const previewWindow = {
        createEl(tag) {
            assert.equal(tag, "template");
            let appended;
            return { content: {
                append(result) { appended = result; },
                querySelectorAll(selector) { return appended.querySelectorAll(selector); },
                get textContent() { return appended.textContent; },
            } };
        },
    };
    const api = await load(["card-preview-ui"], {
        Modal: class {},
        sanitizeHTMLToDom(html) {
            assert.equal(html, original);
            sanitized++;
            return fragment;
        },
    }, {}, previewWindow);
    let adopted = false;
    const owner = { adoptNode(template) { adopted = true; return template; } };
    const { previewFieldText } = api["card-preview-ui"];
    assert.equal(previewFieldText(owner, original, "[Image]"), "Bahnhof\nStation[Image]");
    assert.equal(adopted, true);
    assert.equal(sanitized, 1);
    assert.deepEqual(removed, ["input"]);
    assert.deepEqual(bold.attributes, [{ name: "class", value: "emphasis" }]);
    assert.deepEqual(image.attributes, [{ name: "alt", value: "Station" }]);
    assert.equal(dataImage.attributes[0].value, "data:image/png;base64,iVBORw==");
    assert.deepEqual(link.attributes, [{ name: "aria-description", value: "City" }]);
    assert.equal(previewFieldText(undefined, original, "[Image]"), original);
    assert.equal(adopted, true);
    assert.equal(sanitized, 1);
});

// Keep the real modal event handlers in the test. The host supplies only the DOM helpers.
class PreviewElement {
    constructor(tag, options = {}) {
        this.tag = tag;
        this.text = options.text;
        this.attributes = {...options.attr};
        this.children = [];
        this.classList = require("./dom-class-list.cjs")();
        this.classList.add(...[options.cls ?? []].flat());
    }
    createEl(tag, options) { const el = new PreviewElement(tag, options); this.children.push(el); return el; }
    createDiv(opts) { return this.createEl("div", opts); }
    createSpan(opts) { return this.createEl("span", opts); }
    setText(text) { this.text = text; }
    setAttribute(key, value) { this.attributes[key] = value; }
    addClass(name) { this.classList.add(name); }
    removeClass(name) { this.classList.remove(name); }
    empty() { this.children = []; }
    all() { return [this, ...this.children.flatMap(el => el.all())]; }
    button(text) { return this.all().find(el => el.tag === "button" && el.text === text); }
}
class PreviewHost {
    constructor(app) {
        this.app = app;
        this.modalEl = new PreviewElement("div");
        this.contentEl = this.modalEl.createDiv();
        this.titleEl = this.modalEl.createEl("h2");
    }
    open() { this.app.view = this.contentEl; this.onOpen(); }
    close() { this.onClose?.(); this.releaseReview?.(); }
}

test("card metadata stays together and switching the face never runs the sync action", async () => {
    const app = {};
    let syncs = 0;
    const { "card-preview-ui": card } = await load(["card-preview-ui"], { Modal: PreviewHost, installModalLayout() {} });
    card.openCardPreview(app, {
        source: "Base/Deutsch.md", line: 12, unsaved: true, modelName: "Deutsch", deck: "Words", id: 53,
        fields: [{name:"Word", html:"Haus"}], variants:[{name:"German", front:"Haus", back:"дом", css:""}],
    }, (_en, ru) => ru, async () => { syncs++; });
    const view = app.view;
    const meta = view.all().find(el => el.tag === "dl");
    assert.deepEqual(meta.children.map(pair => pair.children[1].text), ["Deutsch", "Words", "53"]);
    assert.ok(view.all().some(el => el.text?.includes("Несохранённые правки")));
    const footer = view.children.at(-1);
    assert.ok(footer.classList.contains("rudonium-dialog-footer"));
    view.button("Вид карточки").onclick();
    const frame = view.all().find(el => el.tag === "iframe");
    assert.equal(frame.attributes.sandbox, "");
    assert.match(frame.srcdoc, /Haus/);
    view.button("Показать оборот").onclick();
    assert.match(frame.srcdoc, /дом/);
    view.button("Поля").onclick();
    assert.equal(syncs, 0);
    await footer.button("Синхронизировать эту карточку").onclick();
    assert.equal(syncs, 1);
    footer.button("Закрыть").onclick();
    assert.equal(view.children.length, 0);
});

test("comparison lists a source only once and keeps recheck distinct from report navigation", async () => {
    const app = {}, paths = [];
    const api = { ReviewModal: PreviewHost, installModalLayout() {}, openObsidianFile: async (_app, path) => paths.push(path) };
    const { "sync-difference-ui": diff } = await load(["sync-difference-ui"], api, {}, {
        DOMParser: class { parseFromString(value) { return {body:{textContent:value}}; } },
    });
    const notes = [71, 72].map(id => ({
        path: "Notes/" + id + ".md", line: 3, endLine: 4, id, fields: [{name:"Back", expected:"abc", actual:"axc"}],
        complete:true, missingTags:[], extraTags:[], decks:[],
    }));
    let back = 0, recheck = 0;
    const show = entries => diff.openSyncDifferenceReview(app, entries, () => { recheck++; }, 72, () => { back++; }, undefined, en => en);
    show(notes);
    const select = app.view.all().find(el => el.tag === "select");
    assert.equal(select.value, "72");
    assert.equal(app.view.all().filter(el => el.text?.includes("Notes/72.md")).length, 1);
    assert.ok(app.view.all().some(el => el.tag === "mark" && el.text === "x"));
    select.value = "71";
    select.onchange();
    await app.view.button("Open in Obsidian").onclick();
    assert.deepEqual(paths, ["Notes/71.md"]);
    app.view.children.at(-1).button("Recheck").onclick();
    assert.deepEqual([back, recheck], [0, 1]);
    show([notes[0]]);
    assert.ok(!app.view.all().some(el => el.tag === "select"));
    assert.ok(app.view.all().some(el => el.text === "Notes/71.md · lines 3–4"));
    app.view.children.at(-1).button("Back to Report").onclick();
    assert.deepEqual([back, recheck], [1, 1]);
});
