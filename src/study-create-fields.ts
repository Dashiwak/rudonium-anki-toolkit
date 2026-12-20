// SPDX-License-Identifier: GPL-3.0-only
import { setIcon } from 'obsidian'
import { editorSounds, stopVaultAudio } from './audio-editor'
import type { DraftAudio } from './audio-editor'
import type { UiText } from './interface-language'
import { appendTextMark, mergeTextMarks, printTextDraft, readTextDraft, textOrdinals, textParts } from './study-create-text'
import type { TextDraft } from './study-create-text'

export interface StudyText { front: string; back: string; sound?: string }
type Update = (count: number, dirty: boolean) => void

function tool(parent: HTMLElement, label: string, icon: string, click: () => void, iconOnly = false) {
    const button = parent.createEl('button', {attr: {type:'button', title:label, 'aria-label': label}})
    if (icon) setIcon(button.createSpan(), icon)
    if (!iconOnly) button.createSpan({text:label})
    button.onclick = click
    return button
}

function preview(parent: HTMLElement, t: UiText) {
    const pane = parent.createDiv({cls:'rudonium-study-preview'})
    const head = pane.createDiv({cls:'rudonium-study-line'})
    head.createEl('strong',{text:t('Preview','Предпросмотр')})
    const nav = head.createDiv({cls:'rudonium-study-tools'})
    const cards = pane.createDiv()
    return {nav,cards}
}

function field(parent: HTMLElement, label: string, value: string, update: (value: string) => void, sound: DraftAudio, audioField=false) {
    const group=parent.createDiv({cls:'rudonium-study-field'})
    const header=group.createDiv({cls:'rudonium-study-line'})
    header.createEl('strong',{text:label})
    const input=group.createEl('input',{type:'text',attr:{'aria-label':label}})
    const list=group.createDiv({cls:'rudonium-audio-list'})
    let raw=value, suffix=''
    // Only trailing attachments can be detached visually without changing word order. Inline
    // sounds stay in place, and the original alias, alt text and spacing survive a text edit.
    const display=(next:string)=>{
        let offset=next.length
        for (const ref of editorSounds(next).reverse()) {
            if (next.slice(ref.end,offset).trim() || (ref.start && !/\s/u.test(next[ref.start-1]))) break
            offset=ref.start
            while (offset && /\s/u.test(next[offset-1])) offset--
        }
        raw=next
        suffix=next.slice(offset)
        input.value=next.slice(0,offset)
        input.hidden=audioField && !!suffix && !input.value
    }
    const render=sound.attach(header,list,()=>raw,next=>{
        display(next)
        render()
        update(raw)
    })
    input.oninput=()=>{
        // A field consisting exclusively of audio may acquire a text prefix.
        const join=input.value && suffix && !/^\s/u.test(suffix) && !/\s$/u.test(input.value) ? ' ' : ''
        raw=input.value + join + suffix
        render()
        update(raw)
    }
    display(value)
    render()
    return input
}

export function mountStudyPair(parent: HTMLElement, t: UiText, state: StudyText, reversed: boolean, update: Update,
    sound: DraftAudio, names?:string[], format?:(state:StudyText)=>string): void {
    parent.classList.add('rudonium-study-columns')
    const left = parent.createDiv({cls:'rudonium-study-left'})
    const {cards} = preview(parent, t)
    const details=parent.createEl('details',{cls:'rudonium-study-source'})
    details.createEl('summary',{text:'Markdown'})
    const source=details.createEl('code')
    let required:HTMLElement|undefined
    const show = (dirty: boolean) => {
        stopVaultAudio(cards)
        cards.empty()
        for (const [front, back] of reversed ? [[state.front, state.back],[state.back, state.front]] : [[state.front, state.back]]) {
            const row = cards.createDiv({cls:'rudonium-study-card'})
            row.createEl('small',{text:names?.[0] ?? t('Front','Лицевая сторона')})
            sound.preview(row,front || '…')
            row.createEl('hr')
            row.createEl('small',{text:names?.[1] ?? t('Back','Обратная сторона')})
            sound.preview(row,back || '…')
            if (names && state.sound) {
                row.createEl('small',{text:names[2]})
                sound.preview(row,state.sound)
            }
        }
        let count = state.front.trim() && state.back.trim() && (!names || state.sound?.trim()) ? reversed ? 2 : 1 : 0
        if (required) required.setText(state.sound?.trim() ? '' :
            t('The saved rule requires a third field.', 'Сохранённое правило требует заполнить третье поле.'))
        if (format && count) {
            try { source.setText(format(state)) }
            catch { source.setText(t('Check the separators.','Проверьте разделители.')); count=0 }
        } else source.setText('…')
        update(count,dirty)
    }
    const a=field(left,names?.[0] ?? t('Question','Вопрос'),state.front,v=>{state.front=v;show(true)},sound)
    const b=field(left,names?.[1] ?? t('Answer','Ответ'),state.back,v=>{state.back=v;show(true)},sound)
    if (names) {
        field(left,names[2],state.sound ?? '',v=>{state.sound=v;show(true)},sound,true)
        required=left.createEl('small')
    }
    show(false)
    if (!a.value) a.focus()
    else if (!b.value) b.focus()
}

export function mountStudyCloze(parent: HTMLElement, t: UiText, state: StudyText, file: string, update: Update, sound: DraftAudio): void {
    parent.classList.add('rudonium-study-columns')
    const left = parent.createDiv({cls:'rudonium-study-left'})
    const title = left.createDiv({cls:'rudonium-study-line'})
    title.createEl('strong',{text:t('Text','Текст')})
    title.createEl('small',{text:file})
    const area = left.createDiv({cls:'rudonium-study-words',attr:{tabindex:'0','aria-label':t('Select words to hide','Выделите слова для пропуска')}})
    const media=left.createDiv({cls:'rudonium-audio-list'})
    const toolbar = left.createDiv({cls:'rudonium-study-tools'})
    const info = left.createEl('small',{attr:{role:'status'}})
    const extra = field(left,t('Extra','Дополнение'),state.back, value=>{state.back=value;drawPreview();update(count(),true)},sound)
    extra.placeholder = t('On the answer side','На обратной стороне')
    const details = left.createEl('details')
    details.createEl('summary',{text:t('Show Markdown','Показать Markdown')})
    const raw = details.createEl('input',{type:'text', attr:{'aria-label':'Markdown'}})
    raw.value = state.front
    const {nav,cards} = preview(parent,t)
    let draft = readTextDraft(state.front)
    let highest = Math.max(0,...(draft ? textOrdinals(draft) : []))
    let position = 0
    const chosen = new Set<number>()
    const history: string[] = []
    const count = () => draft ? textOrdinals(draft).length : 0
    const renderSounds=sound.attach(title,media,()=>state.front,v=>{
        history.push(state.front)
        if (history.length>60) history.shift()
        raw.value=state.front=v
        refresh(true)
    })
    function drawPreview() {
        nav.empty()
        stopVaultAudio(cards)
        cards.empty()
        if (!draft || !count()) {
            cards.createEl('small',{text:t('Select a word and click “Gap”.','Выделите слово и нажмите «Пропуск».')})
            return
        }
        const ids = textOrdinals(draft)
        position = Math.min(position, ids.length - 1)
        if (ids.length > 1) {
            tool(nav,t('Previous card','Предыдущая карточка'),'chevron-left',()=>{position--;drawPreview()},true).disabled = !position
            nav.createSpan({text:t((position+1)+' of '+ids.length,(position+1)+' из '+ids.length)})
            tool(nav,t('Next card','Следующая карточка'),'chevron-right',()=>{position++;drawPreview()},true).disabled = position === ids.length - 1
        }
        for (const answer of [false,true]) {
            const row = cards.createDiv({cls:'rudonium-study-card'})
            row.createEl('small',{text:answer ? t('Answer','Ответ') : t('Question','Вопрос')})
            for (const part of textParts(draft,ids[position],answer)) {
                const span = row.createSpan()
                sound.preview(span,part.text)
                if (part.active) span.classList.add('rudonium-study-accent')
            }
            if (answer && state.back) sound.preview(row.createEl('small'),state.back)
        }
    }

    function change(next: TextDraft | undefined) {
        if (!next) return
        const value = printTextDraft(next)
        if (value === state.front) return
        history.push(state.front)
        if (history.length > 60) history.shift()
        raw.value = state.front = value
        refresh(true)
    }
    const add = tool(toolbar,t('Gap','Пропуск'),'plus',()=>{
        const selection = area.ownerDocument.getSelection()
        if (draft && selection && !selection.isCollapsed && selection.rangeCount) {
            const range = selection.getRangeAt(0)
            if (area.contains(range.startContainer) && area.contains(range.endContainer)) {
                const before = area.ownerDocument.createRange()
                before.selectNodeContents(area)
                before.setEnd(range.startContainer,range.startOffset)
                const start = before.toString().length
                const end=start+range.toString().length
                const next = editorSounds(draft.text).some(ref=>start<ref.end && end>ref.start) ?
                    undefined : appendTextMark(draft,start,end,highest)
                if (next) {
                    position = textOrdinals(next).length - 1
                    return change(next)
                }
            }
        }
        info.setText(t('Select text outside the existing gaps.', 'Выделите текст вне существующих пропусков.'))
    })
    add.onmousedown = e=>e.preventDefault()
    const group = tool(toolbar,t('Group','Объединить'),'link',()=>{
        if (draft && chosen.size > 1) change(mergeTextMarks(draft,chosen))
        else info.setText(t('Click two highlighted words to group them.', 'Нажмите на два выделенных слова для объединения.'))
    })
    const remove = tool(toolbar,t('Remove selected gaps','Снять выбранные пропуски'),'eraser',()=>{
        if (draft && chosen.size) change({...draft,marks:draft.marks.filter((_m,i)=>!chosen.has(i))})
    },true)
    const undo = tool(toolbar,t('Undo','Отменить действие'),'undo-2',()=>{
        const previous = history.pop()
        if (previous !== undefined) {raw.value=state.front=previous;refresh(true)}
    },true)
    tool(toolbar,t('Edit text','Изменить текст'),'pencil',()=>{details.open=true;raw.focus()},true)

    function refresh(dirty: boolean) {
        renderSounds()
        area.empty()
        chosen.clear()
        info.setText('')
        draft = readTextDraft(state.front)
        if (draft) {
            highest = Math.max(highest,...textOrdinals(draft))
            for (const part of textParts(draft)) {
                const span = area.createSpan({text:part.text})
                if (!part.mark) continue
                const index = draft.marks.indexOf(part.mark)
                span.classList.add('rudonium-study-mark')
                span.dataset.number = String(part.mark.id)
                span.tabIndex = 0
                span.setAttribute('role','button')
                span.setAttribute('aria-pressed','false')
                span.setAttribute('aria-label', t('Gap ','Пропуск ') + part.mark.id + ' · ' + part.text)
                const toggle = () => {
                    if (chosen.has(index)) chosen.delete(index)
                    else chosen.add(index)
                    span.setAttribute('aria-pressed',String(chosen.has(index)))
                    remove.disabled = !chosen.size
                }
                span.onclick = toggle
                span.onkeydown = e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();toggle()}}
            }
        } else info.setText(t('Check the cloze markers in Markdown.', 'Проверьте обозначения пропусков в Markdown.'))
        add.disabled = !draft?.text
        group.disabled = (draft?.marks.length ?? 0)<2
        remove.disabled = true
        undo.disabled = !history.length
        drawPreview()
        update(count(),dirty)
    }
    raw.oninput = () => { state.front = raw.value; refresh(true) }
    refresh(false)
    if (!draft?.text) {details.open=true;raw.focus()}
}
