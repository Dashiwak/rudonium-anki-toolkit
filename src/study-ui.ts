// SPDX-License-Identifier: GPL-3.0-only
/**
 * Локальные примеры для редактора правил. Используются только учебные данные,
 * без чтения хранилища и без HTML из шаблонов Anki.
 */
import type { UiText } from './interface-language'
import type { StudyOptions } from './study-rules'

export function studyFormatName(kind: StudyOptions['kind'], t: UiText): string {
    if (kind === 'image') return t('Image masks', 'Маски на изображении')
    if (kind === 'cloze') return t('Text deletions', 'Пропуски в тексте')
    return t('Single line · two fields', 'Одна строка · два поля')
}

function studyExample(options: StudyOptions, t: UiText): string[] {
    switch (options.kind) {
        case 'cloze': return ['{{c1::', t('Vienna', 'Вена'), '}}']
        case 'image': return [studyFormatName(options.kind, t)]
        case 'reverse': return [t('Word', 'Слово'), options.separator, t('Translation', 'Перевод')]
        case 'basic': return [t('Question', 'Вопрос'), options.separator, t('Answer', 'Ответ')]
    }
}

export function paintStudyFormat(el: HTMLElement, options: StudyOptions, t: UiText): void {
    const parts = studyExample(options, t)
    parts.forEach((value, index) => {
        const accent = options.kind === 'cloze' ? index !== 1 : index === 1
        const space = options.kind !== 'cloze' && index > 0 ? ' ' : ''
        el.createSpan({ text: space + value, cls: accent ? 'rudonium-study-syntax' : 'rudonium-study-value' })
    })
}

function sampleCard(parent: HTMLElement, ordinal: number, t: UiText): HTMLElement {
    const card = parent.createDiv({ cls: 'rudonium-study-example' })
    card.createEl('small', { text: t('Card ', 'Карточка ') + ordinal })
    return card.createDiv()
}

function sampleSource(parent: HTMLElement, markdown: string, count: number, t: UiText): void {
    parent.createEl('small', { text: t('Sample Markdown', 'Пример Markdown') })
    parent.createEl('pre', { text: markdown, cls: 'rudonium-rule-example' })
    parent.createEl('strong', { text: count === 2 ? t('1 note · 2 cards', '1 запись · 2 карточки') :
        t('1 note · 1 card', '1 запись · 1 карточка') })
}

export function paintStudySample(parent: HTMLElement, options: StudyOptions, t: UiText): void {
    parent.empty()
    if (options.kind === 'image') {
        paintImageSample(parent, options.hideAll, t)
        return
    }
    parent.createEl('h3', { text: t('Card preview', 'Образец карточки') })
    const city = t('Vienna', 'Вена')
    if (options.kind === 'cloze') {
        const phrase = t(' is the capital of ', ' — столица ')
        const country = t('Austria', 'Австрии')
        sampleSource(parent, '{{c1::' + city + '}}' + phrase + '{{c2::' + country + '}}.', 2, t)
        const first = sampleCard(parent, 1, t)
        first.createSpan({ text: '[…]', cls: 'rudonium-study-syntax' })
        first.createSpan({ text: phrase + country + '.' })
        const second = sampleCard(parent, 2, t)
        second.createSpan({ text: city + phrase })
        second.createSpan({ text: '[…]', cls: 'rudonium-study-syntax' })
        second.createSpan({ text: '.' })
        return
    }
    const reverse = options.kind === 'reverse'
    const question = reverse ? city : t('Capital of Austria?', 'Столица Австрии?')
    const answer = reverse ? 'Wien' : city
    sampleSource(parent, [question, options.separator, answer].join(' '), reverse ? 2 : 1, t)
    sampleCard(parent, 1, t).setText(question + ' → ' + answer)
    if (reverse) sampleCard(parent, 2, t).setText(answer + ' → ' + question)
}

// A fresh, self-contained diagram for each question. Omit the hidden labels from
// the SVG entirely, including the accessible alternative, until Reveal is pressed.
function houseSvg(index: number, hideAll: boolean, revealed: boolean): string {
    const label = (n: number, x: number, y: number, w: number, title: string) => {
        const active = n === index
        const hidden = active ? !revealed : hideAll
        const color = active ? '#6237a6' : '#1f2937'
        const background = hidden ? (active ? '#e7dcff' : '#e5e7eb') : active ? '#f5f0ff' : 'white'
        return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="36" rx="4" fill="' + background + '" stroke="' +
            (hidden || active ? (active ? '#9969de' : '#bec5cd') : 'none') + '"/>' +
            '<text x="' + (x + w / 2) + '" y="' + (y + 24) + '" fill="' + color + '" text-anchor="middle" font-weight="' +
            (active ? 700 : 500) + '">' + (hidden ? (active ? '?' : '…') : title) + '</text>'
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="460" height="300" viewBox="0 0 460 300" font-family="Segoe UI, sans-serif" font-size="18">
<defs>
 <linearGradient id="wall" x2="0.7" y2="1"><stop stop-color="#ffeac1"/><stop offset="1" stop-color="#f2bc7d"/></linearGradient>
 <linearGradient id="slates" x2="0.2" y2="1"><stop stop-color="#de8b4c"/><stop offset="1" stop-color="#b7472e"/></linearGradient>
 <pattern id="tiles" width="18" height="11" patternUnits="userSpaceOnUse" patternTransform="skewX(-35)">
  <path d="M0 0V11M9 0V11M0 10Q5 13 9 10Q14 13 18 10" fill="none" stroke="#7c2d12" stroke-opacity=".5" stroke-width="1.5"/>
 </pattern>
</defs>
<rect width="460" height="300" fill="#fff"/>
<ellipse cx="227" cy="263" rx="157" ry="12" fill="#e9e9d8"/>
<path d="M189 21V66L215 70V21Z" fill="#d79c68"/><path d="M184 21H220V14H184Z" fill="#ae6840"/>
<path d="M106 131L161 56L280 31L334 133V250L229 266L106 242Z" fill="url(#wall)" stroke="#b48153" stroke-width="2"/>
<path d="M106 131L226 145L229 266L106 242Z" fill="#d49b60" opacity=".62"/>
<path d="M90 139L165 39L279 26L220 159Z" fill="url(#slates)"/>
<path d="M90 139L165 39L279 26L220 159Z" fill="url(#tiles)"/>
<path d="M90 139L220 159L279 26L347 137" stroke="#924329" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
<path d="M165 39L279 26L347 135" stroke="#ef9b53" stroke-width="5" stroke-linejoin="round" fill="none"/>
<circle cx="280" cy="105" r="15" fill="#588195" stroke="#fcf1d0" stroke-width="5"/>
<path d="M280 92V119M267 105H293" stroke="#fcf1d0" stroke-width="3"/>
<path d="M138 249V190A22 22 0 0 1 184 190V258Z" fill="#568063" stroke="#ffe0a6" stroke-width="7"/>
<path d="M146 196H176V241H146Z" fill="#45725b" stroke="#739569" stroke-width="3"/>
<circle cx="172" cy="222" r="3" fill="#ffd974"/>
<path d="M130 247L189 257L189 266L128 256Z" fill="#ad9e8d"/>
<path d="M256 155H306V214H256Z" fill="#6397b2" stroke="#fff4d7" stroke-width="6"/>
<path d="M281 155V214M256 180H306" fill="none" stroke="#fff4d7" stroke-width="4"/>
<path d="M236 153H249V213H236ZM313 153H326V213H313Z" fill="#537b89"/>
<path d="M251 211H311L306 226H256Z" fill="#b85d45"/>
<g fill="#60874b"><ellipse cx="281" cy="210" rx="30" ry="6"/><circle cx="103" cy="230" r="16"/><circle cx="91" cy="246" r="15"/><circle cx="115" cy="245" r="12"/><circle cx="330" cy="240" r="16"/><circle cx="349" cy="249" r="12"/></g>
<g fill="#f3b443"><circle cx="268" cy="205" r="5"/><circle cx="280" cy="207" r="4"/><circle cx="295" cy="205" r="5"/><circle cx="99" cy="225" r="4"/><circle cx="343" cy="249" r="4"/></g>
<path d="M103 54L183 91M293 170L363 111M148 222L83 271" fill="none" stroke="white" stroke-width="5"/>
<path d="M103 54L183 91M293 170L363 111M148 222L83 271" fill="none" stroke="#6b4c34" stroke-width="2"/>
<g fill="#6b4c34" stroke="white" stroke-width="2"><circle cx="183" cy="91" r="4"/><circle cx="293" cy="170" r="4"/><circle cx="148" cy="222" r="4"/></g>
${label(0, 7, 24, 107, 'das Dach')}
${label(1, 335, 79, 120, 'das Fenster')}
<text x="12" y="283" fill="#1f2937">die Tür</text></svg>`
}

function paintImageSample(parent: HTMLElement, hideAll: boolean, t: UiText): void {
    let index = 0, revealed = false
    const heading = parent.createDiv({ cls: 'rudonium-study-image-heading' })
    heading.createEl('h3', { text: t('Card preview', 'Образец карточки') })
    const nav = heading.createDiv()
    const previous = nav.createEl('button', { text: '‹', attr: { type: 'button', 'aria-label': t('Previous card', 'Предыдущая карточка') } })
    const step = nav.createSpan({ attr: { 'aria-live': 'polite' } })
    const next = nav.createEl('button', { text: '›', attr: { type: 'button', 'aria-label': t('Next card', 'Следующая карточка') } })
    const image = parent.createEl('img', { cls: 'rudonium-study-diagram' })
    const toggle = parent.createEl('button', { cls: 'rudonium-study-reveal', attr: { type: 'button' } })
    const draw = () => {
        step.setText((index + 1) + t(' of 2', ' из 2'))
        image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(houseSvg(index, hideAll, revealed))
        const subject = index ? t('Window', 'Окно') : t('Roof', 'Крыша')
        image.alt = subject + (revealed ? ' · ' + (index ? 'das Fenster' : 'das Dach') : ' · ?')
        toggle.setText(revealed ? t('Hide answer', 'Скрыть ответ') : t('Show answer', 'Показать ответ'))
        toggle.setAttribute('aria-pressed', String(revealed))
    }
    previous.onclick = next.onclick = () => { index = 1 - index; revealed = false; draw() }
    toggle.onclick = () => { revealed = !revealed; draw() }
    draw()
}

let nextControlId = 0

/** Reuse the surrounding rule editor and its single save/cancel transaction. */
export function mountStudyOptions(container: HTMLElement, preview: HTMLElement, fields: readonly string[],
    options: StudyOptions, t: UiText, update: (next: StudyOptions) => string): () => boolean {
    const id = 'rudonium-study-' + (++nextControlId)
    const panel = container.createDiv({ cls: 'rudonium-study-controls' })
    let error = ''
    const draw = () => {
        error = update(options)
        if (!error) paintStudySample(preview, options, t)
        else {
            preview.empty()
            preview.createEl('p', { cls: 'rudonium-rule-error', text: error, attr: { role: 'alert' } })
        }
    }
    paintStudySample(preview, options, t)
    if (options.kind === 'image') {
        const choices = panel.createEl('fieldset', { cls: 'rudonium-study-choices' })
        choices.createEl('legend', { text: t('Hide', 'Что скрывать') })
        for (const all of [false, true]) {
            const row = choices.createEl('label')
            const radio = row.createEl('input', { attr: { type: 'radio', name: id + '-mode' } })
            radio.checked = options.hideAll === all
            row.createSpan({ text: all ? t('All areas', 'Все области') : t('One area', 'Одну область') })
            radio.onchange = () => {
                if (!radio.checked) return
                options.hideAll = all
                draw()
            }
        }
        const label = panel.createEl('label', { cls: 'rudonium-study-option' })
        label.createSpan({ text: t('Default tool', 'Инструмент по умолчанию') })
        const tool = label.createEl('select', { cls: 'dropdown' })
        tool.createEl('option', { value: 'rect', text: t('Rectangle', 'Прямоугольник') })
        tool.createEl('option', { value: 'ellipse', text: t('Ellipse', 'Эллипс') })
        tool.createEl('option', { value: 'polygon', text: t('Polygon', 'Многоугольник') })
        tool.value = options.tool
        tool.onchange = () => {
            options.tool = tool.value === 'ellipse' || tool.value === 'polygon' ? tool.value : 'rect'
            draw()
        }
        panel.createDiv({ cls: 'setting-item-description', text: t('Masks are stored separately from the image.',
            'Маски хранятся отдельно от изображения.') })
    } else if (options.kind === 'cloze') {
        const label = panel.createEl('label', { cls: 'rudonium-study-option' })
        label.createSpan({ text: t('Field with deletions', 'Поле с пропусками') })
        const field = label.createEl('select', { cls: 'dropdown' })
        field.createEl('option', { text: fields[0], value: fields[0] })
        // Reordering a cloze model is a structural change in Anki.
        field.disabled = true
        const details = panel.createEl('details', { cls: 'rudonium-study-aliases' })
        details.open = options.curly || options.highlights
        details.createEl('summary', { text: t('Additional notation', 'Дополнительные обозначения') })
        const toggle = (name: string, text: string, active: boolean) => {
            const row = details.createEl('label')
            row.createSpan({ text: name })
            row.createEl('code', { text })
            const box = row.createEl('input', { cls: 'rudonium-study-switch', attr: { type: 'checkbox', role: 'switch' } })
            box.checked = active
            return box
        }
        const curly = toggle(t('Braces', 'Фигурные скобки'), t('{text}', '{текст}'), options.curly)
        const highlights = toggle(t('Highlight', 'Выделение'), t('==text==', '==текст=='), options.highlights)
        const hint = details.createDiv({ cls: 'setting-item-description' })
        const hintText = () => {
            hint.empty()
            hint.setText(t('Shortcuts apply only to lines starting with @cloze.',
                'Сокращения работают только в строках с меткой @cloze.'))
            if (!options.curly && !options.highlights) return
            hint.createEl('code', { text: '@cloze ' + (options.highlights ?
                t('==Vienna== is the capital of Austria.', '==Вена== — столица Австрии.') :
                t('{Vienna} is the capital of Austria.', '{Вена} — столица Австрии.')) })
        }
        hintText()
        curly.onchange = highlights.onchange = () => {
            options.curly = curly.checked
            options.highlights = highlights.checked
            hintText()
            draw()
        }
    } else {
        const label = panel.createEl('label', { cls: 'rudonium-study-option' })
        label.createSpan({ text: t('Separator', 'Разделитель') })
        const input = label.createEl('input', { attr: { type: 'text', list: id, spellcheck: 'false', required: 'true' } })
        input.value = options.separator
        const suggestions = label.createEl('datalist', { attr: { id } })
        for (const sep of ['::', ':::', '=>', '→']) suggestions.createEl('option', { value: sep })
        input.oninput = () => {
            options.separator = input.value
            draw()
            input.setAttribute('aria-invalid', String(!!error))
        }
        panel.createDiv({ cls: 'setting-item-description', text: t('In Markdown, add a space on each side.',
            'В заметке ставьте пробелы по обе стороны разделителя.') })
        return () => { if (error) input.focus(); return !error }
    }
    return () => !error
}
