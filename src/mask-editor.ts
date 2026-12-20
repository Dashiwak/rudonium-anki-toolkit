// SPDX-License-Identifier: GPL-3.0-only
/** Draw on a transparent SVG layer. The source attachment is never rewritten. */
import { setIcon } from 'obsidian'
import type { UiText } from './interface-language'
import { MAX_MASK_ID, encodeMasks, maskBounds } from './mask-codec'
import type { MaskPoint, MaskTool, StudyMask } from './mask-codec'

export interface MaskState {
    file: string
    url: string
    tool: MaskTool
    hideAll: boolean
    masks: StudyMask[]
    onChange?: () => void
    busy?: boolean
}

type Tool = MaskTool | 'select'
type Corner = 'nw' | 'ne' | 'sw' | 'se'
type Drag = {
    pointer: number
    from: MaskPoint
    index: number
    anchor?: MaskPoint
    shape?: 'rect' | 'ellipse'
    tentative?: StudyMask[]
}
const corners: Corner[] = ['nw', 'ne', 'sw', 'se']
const clamp = (x: number) => Math.max(0, Math.min(1, x))

function corner(mask: StudyMask, which: Corner): MaskPoint {
    return { x: mask.left + (which[1] === 'e' ? mask.width : 0), y: mask.top + (which[0] === 's' ? mask.height : 0) }
}

function moved(mask: StudyMask, x: number, y: number): StudyMask {
    const next = { ...mask, left: clamp(mask.left + x), top: clamp(mask.top + y) }
    if (mask.points) next.points = mask.points.map(p => ({x: clamp(p.x + x), y: clamp(p.y + y)}))
    return next
}

function resized(mask: StudyMask, a: MaskPoint, b: MaskPoint): StudyMask {
    const box = maskBounds([a, b])
    const next = { ...mask, ...box }
    if (mask.points) {
        const old = maskBounds(mask.points)
        next.points = mask.points.map(p => ({
            x: clamp(box.left + box.width * ((p.x - old.left) / old.width)),
            y: clamp(box.top + box.height * ((p.y - old.top) / old.height)),
        }))
    }
    return next
}

export function mountMaskEditor(container: HTMLElement, state: MaskState, t: UiText, chooseImage: () => void): { dispose(): void } {
    const doc = container.ownerDocument
    const root = container.createDiv({cls: 'rudonium-mask-editor'})
    const work = root.createDiv({cls: 'rudonium-mask-work'})
    const bar = work.createDiv({cls: 'rudonium-mask-tools'})
    const viewport = work.createDiv({cls: 'rudonium-mask-viewport'})
    const stage = viewport.createDiv({cls: 'rudonium-mask-stage'})
    const image = stage.createEl('img', {attr: {alt: state.file, draggable: 'false'}})
    const ns = 'http://www.w3.org/2000/svg'
    const canvas = doc.createElementNS(ns, 'svg')
    canvas.classList.add('rudonium-mask-canvas')
    canvas.setAttribute('tabindex', '0')
    canvas.setAttribute('aria-label', t('Mask editor', 'Разметка масок'))
    stage.appendChild(canvas)
    const hint = work.createDiv({cls: 'rudonium-mask-hint', attr: {role: 'status'}})
    const side = root.createDiv({cls: 'rudonium-mask-side'})
    let tool: Tool = state.tool
    let selected = new Set<number>()
    let highId = Math.max(0, ...state.masks.map(m => m.id))
    let polygon: MaskPoint[] = []
    let drag: Drag | undefined
    let previewId: number | undefined
    let revealed = false
    let loaded = false, disposed = false
    let failed = false
    const history: { masks: StudyMask[]; hideAll: boolean; highId: number }[] = []
    const names: Record<Tool,string> = {
        select: t('Select', 'Выбрать'), rect: t('Rectangle', 'Прямоугольник'),
        ellipse: t('Ellipse', 'Эллипс'), polygon: t('Polygon', 'Многоугольник'),
    }
    function button(parent: HTMLElement, action: string, label: string, click: () => void, icon?: string, onlyIcon = false) {
        const el = parent.createEl('button', {cls: onlyIcon ? 'clickable-icon' : 'rudonium-mask-button',
            attr: {type: 'button', 'aria-label': label, title: label, 'data-action': action}})
        if (icon) setIcon(onlyIcon ? el : el.createSpan(), icon)
        if (!onlyIcon) el.createSpan({text: label})
        el.onclick = click
        return el
    }
    const tools = new Map<Tool, HTMLButtonElement>()
    const icons: Record<Tool, string> = {select: 'mouse-pointer-2', rect: 'square', ellipse: 'circle', polygon: 'pentagon'}
    for (const kind of Object.keys(names) as Tool[]) {
        const el = button(bar, 'tool', names[kind], () => {
            tool = kind
            drag = undefined
            polygon = []
            refresh()
        }, icons[kind], true)
        el.dataset.tool = kind
        tools.set(kind, el)
    }
    const undoButton = button(bar, 'undo', t('Undo', 'Отменить действие'), undo, 'undo-2', true)
    const removeButton = button(bar, 'delete', t('Delete selected masks', 'Удалить выбранные маски'), remove, 'trash-2', true)
    const finish = button(bar, 'finish', t('Close shape', 'Замкнуть'), closePolygon)
    const cancel = button(bar, 'cancel', t('Cancel drawing', 'Отменить рисование'), cancelDraft, 'x', true)
    const zoom = bar.createEl('select', {cls: 'rudonium-mask-zoom', attr: {'aria-label': t('Zoom', 'Масштаб')}})
    for (const scale of [50, 75, 100, 125, 150, 200, 300, 400]) zoom.createEl('option', {value: String(scale), text: scale + ' %'})
    zoom.value = '100'
    zoom.onchange = resize
    const choose = button(viewport, 'choose', t('Choose image…', 'Выбрать изображение…'), chooseImage, 'image')
    const ids = () => [...new Set(state.masks.map(m => m.id))].sort((a, b) => a - b)
    function show(message: string) {
        hint.textContent = message
    }
    function limit() {
        show(t('No more mask numbers are available for this note.', 'Для этой записи закончились номера масок.'))
    }
    function refresh() {
        if (disposed) return
        const viewing = previewId !== undefined
        state.busy = !!drag || !!polygon.length || !loaded
        root.classList.toggle('is-preview', viewing)
        stage.hidden = !loaded
        choose.hidden = loaded || !!state.url && !failed
        for (const [kind, el] of tools) {
            el.hidden = viewing
            el.disabled = !loaded
            el.setAttribute('aria-pressed', String(kind === tool))
        }
        canvas.classList.toggle('is-selecting', tool === 'select')
        undoButton.hidden = removeButton.hidden = viewing
        removeButton.disabled = !selected.size || !!polygon.length
        undoButton.disabled = !polygon.length && !history.length
        finish.hidden = cancel.hidden = !polygon.length
        finish.disabled = polygon.length < 3
        if (failed) show(t('Image unavailable. Check the attachment.', 'Не удалось открыть изображение. Проверьте вложение.'))
        else if (!loaded || viewing) show('')
        else if (polygon.length) show(t('Click the first point to close the polygon.', 'Нажмите на первую точку, чтобы замкнуть многоугольник.'))
        else if (tool === 'polygon') show(t('Click to mark each vertex.', 'Щёлкните по очереди на вершинах многоугольника.'))
        else if (tool === 'select') show(t('Shift-click to select multiple shapes.', 'Удерживайте Shift, чтобы выбрать несколько фигур.'))
        else show(t('Drag to draw. Shift-click to select multiple shapes.', 'Протяните мышью для разметки. Shift — выбрать несколько фигур.'))
        renderSide()
        resize()
        state.onChange?.()
    }
    function commit(masks: StudyMask[], selection: Iterable<number>, hideAll = state.hideAll) {
        try {
            if (masks.length) encodeMasks(masks, hideAll)
        } catch {
            refresh()
            show(t('Draw a larger, non-empty shape.', 'Нарисуйте фигуру с ненулевой площадью.'))
            return
        }
        // All edits replace shapes instead of mutating the undo snapshots.
        history.push({masks: state.masks, hideAll: state.hideAll, highId})
        if (history.length > 50) history.shift()
        selected = new Set(selection)
        state.masks = masks
        state.hideAll = hideAll
        highId = Math.max(highId, ...masks.map(m => m.id))
        refresh()
    }
    function cancelDraft() {
        drag = undefined
        polygon = []
        refresh()
    }
    function undo() {
        if (drag) return cancelDraft()
        if (polygon.length) {
            polygon.pop()
            return refresh()
        }
        const previous = history.pop()
        if (!previous) return
        state.masks = previous.masks
        state.hideAll = previous.hideAll
        highId = previous.highId
        selected.clear()
        refresh()
    }
    function remove() {
        if (selected.size && !drag && !polygon.length) commit(state.masks.filter((_, i) => !selected.has(i)), [])
    }
    function groups() {
        return new Set([...selected].map(i => state.masks[i].id))
    }
    function regroup() {
        const targets = groups()
        if (!targets.size) return
        const join = targets.size > 1
        const first = Math.min(...targets)
        let next = highId, seen = false
        const selection: number[] = []
        const masks = state.masks.map((mask, i) => {
            if (!targets.has(mask.id)) return mask
            selection.push(i)
            const id = join || !seen ? first : ++next
            seen = true
            return {...mask, id}
        })
        if (next > MAX_MASK_ID) return limit()
        commit(masks, selection)
    }
    function select(i: number, multiple: boolean) {
        if (!multiple) selected.clear()
        if (multiple && selected.has(i)) selected.delete(i)
        else selected.add(i)
    }
    function renderSide() {
        const scroll = side.querySelector<HTMLElement>('.rudonium-mask-list')?.scrollTop ?? 0
        side.replaceChildren()
        if (previewId !== undefined) {
            const all = ids(), current = all.indexOf(previewId)
            const nav = side.createDiv({cls: 'rudonium-mask-nav'})
            const change = (i: number) => {
                previewId = all[i]
                revealed = false
                refresh()
            }
            button(nav, 'previous', t('Previous', 'Назад'), () => change(current - 1), 'chevron-left', true).disabled = current === 0
            nav.createEl('strong', {text: (current + 1) + t(' of ', ' из ') + all.length})
            button(nav, 'next', t('Next', 'Далее'), () => change(current + 1), 'chevron-right', true).disabled = current === all.length - 1
            button(side, 'answer', revealed ? t('Show question', 'Показать вопрос') : t('Show answer', 'Показать ответ'), () => {
                revealed = !revealed
                refresh()
            }).classList.add('mod-cta')
            button(side, 'edit', t('Edit masks', 'К разметке'), () => { previewId = undefined; refresh() }, 'pencil')
            return
        }
        side.createEl('strong', {text: t('Image', 'Изображение')})
        const row = side.createDiv({cls: 'rudonium-mask-file'})
        if (state.file) row.createSpan({text: state.file.split('/').pop(), attr: {title: state.file}})
        button(row, 'replace', state.file ? t('Replace…', 'Заменить…') : t('Choose…', 'Выбрать…'), chooseImage)
        const label = side.createEl('label', {text: t('Hide', 'Что скрывать')})
        const mode = label.createEl('select', {cls: 'rudonium-mask-mode'})
        mode.createEl('option', {value: 'one', text: t('One area', 'Одну область')})
        mode.createEl('option', {value: 'all', text: t('All areas', 'Все области')})
        mode.value = state.hideAll ? 'all' : 'one'
        mode.onchange = () => commit(state.masks, selected, mode.value === 'all')
        side.createEl('strong', {text: t('Masks', 'Маски')})
        const list = side.createDiv({cls: 'rudonium-mask-list'})
        if (!state.masks.length) list.createSpan({text: t('No masks yet', 'Масок пока нет')})
        state.masks.forEach((mask, i) => {
            const row = list.createEl('button', {attr: { type: 'button', 'aria-pressed': String(selected.has(i)) }})
            row.createSpan({cls: 'rudonium-mask-number', text: String(mask.id)})
            row.createSpan({text: names[mask.shape]})
            row.onclick = e => {
                select(i, e.shiftKey || e.ctrlKey || e.metaKey)
                refresh()
                side.querySelectorAll<HTMLButtonElement>('.rudonium-mask-list button')[i]?.focus({ preventScroll: true })
            }
        })
        list.scrollTop = scroll
        const target = groups()
        const separate = target.size === 1 && state.masks.filter(m => target.has(m.id)).length > 1
        button(side, 'group', separate ? t('Ungroup', 'Разъединить') : t('Group', 'Объединить'),
            regroup, separate ? 'unlink' : 'link').disabled = !!polygon.length || !separate && target.size < 2
        button(side, 'preview', t('Preview', 'Предпросмотр'), () => {
            previewId = ids()[0]
            revealed = false
            refresh()
        }, 'eye').disabled = !state.masks.length || !!state.busy
    }
    function resize() {
        if (!loaded || disposed) return
        const width = Math.min(viewport.clientWidth, viewport.clientHeight * image.naturalWidth / image.naturalHeight)
        stage.style.width = Math.max(1, width * Number(zoom.value) / 100) + 'px'
        paint()
    }
    function svg(tag: keyof SVGElementTagNameMap, attrs: Record<string, string | number>) {
        const node = doc.createElementNS(ns, tag)
        for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value))
        canvas.appendChild(node)
        return node
    }
    function paint() {
        if (!loaded || disposed) return
        const {width: w, height: h} = canvas.getBoundingClientRect()
        if (!w || !h) return
        canvas.setAttribute('viewBox', '0 0 ' + w + ' ' + h)
        canvas.replaceChildren()
        const vertices = (points: MaskPoint[]) => points.map(p => p.x * w + ',' + p.y * h).join(' ')
        const drawing = drag?.tentative ?? state.masks
        drawing.forEach((mask, index) => {
            const active = selected.has(index)
            const preview = previewId !== undefined
            if (preview && (mask.id === previewId ? revealed : !state.hideAll)) return
            const x = mask.left * w, y = mask.top * h, width = mask.width * w, height = mask.height * h
            const shape = mask.shape === 'polygon' ? svg('polygon', { points: vertices(mask.points!) }) :
                mask.shape === 'ellipse' ? svg('ellipse', { cx: x + width / 2, cy: y + height / 2, rx: width / 2, ry: height / 2 }) :
                    svg('rect', { x, y, width, height })
            shape.dataset.mask = String(index)
            shape.classList.add(preview ? (mask.id === previewId ? 'is-question' : 'is-hidden-area') :
                active ? 'is-chosen' : 'is-region')
            if (preview) {
                if (mask.id === previewId && width >= 18 && height >= 18)
                    svg('text', {x: x + width / 2, y: y + height / 2, class: 'is-question-mark'}).textContent = '?'
                return
            }
            const cx = Math.max(12, x - 5), cy = Math.max(12, y - 5)
            svg('circle', {cx, cy, r: mask.id > 99 ? 13 : 11, class: 'is-number'})
            svg('text', {x: cx, y: cy}).textContent = String(mask.id)
        })
        if (previewId !== undefined) return
        for (const index of selected) {
            const mask = drawing[index]
            if (!mask) continue
            for (const which of corners) {
                const p = corner(mask, which)
                svg('rect', {x: p.x * w - 4, y: p.y * h - 4, width: 8, height: 8, class: 'is-handle',
                    'data-mask': index, 'data-corner': which})
            }
        }
        if (polygon.length) {
            svg('polyline', {points: vertices(polygon), class: 'is-pending'})
            polygon.forEach(({x, y}, i) => svg('circle', {cx: x * w, cy: y * h, r: i ? 3 : 6,
                class: 'is-point', 'data-point': i}))
        }
    }
    function closePolygon() {
        if (polygon.length < 3) return
        if (highId >= MAX_MASK_ID) return limit()
        const points = polygon
        polygon = []
        const mask: StudyMask = {shape: 'polygon', points, ...maskBounds(points), id: highId + 1}
        commit([...state.masks, mask], [state.masks.length])
    }
    function position(event: PointerEvent): MaskPoint {
        const bounds = canvas.getBoundingClientRect()
        return { x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height) }
    }
    function translate(x: number, y: number) {
        for (const i of selected) {
            const m = state.masks[i]
            const bounds = m.points ? maskBounds(m.points) : m
            x = Math.max(-bounds.left, Math.min(1 - bounds.left - bounds.width, x))
            y = Math.max(-bounds.top, Math.min(1 - bounds.top - bounds.height, y))
        }
        return state.masks.map((m, i) => selected.has(i) ? moved(m, x, y) : m)
    }
    canvas.onpointerdown = event => {
        if (!loaded || disposed || drag || previewId !== undefined || event.button !== 0) return
        event.preventDefault()
        canvas.focus({preventScroll: true})
        const target = event.target as SVGElement
        const index = Number(target.dataset.mask)
        const from = position(event)
        if (polygon.length && target.dataset.point === '0') return closePolygon()
        if (!polygon.length && state.masks[index] && !event.altKey) {
            if (event.shiftKey || event.ctrlKey || event.metaKey) {
                select(index, true)
                return refresh()
            }
            if (!selected.has(index)) select(index, false)
            const c = corners.indexOf(target.dataset.corner as Corner)
            const anchor = c >= 0 ? corner(state.masks[index], corners[3 - c]) : undefined
            drag = { from, pointer: event.pointerId, index, anchor }
        } else {
            selected.clear()
            if (tool === 'select') return refresh()
            if (highId >= MAX_MASK_ID) return limit()
            if (tool === 'polygon') {
                const last = polygon.at(-1)
                if (last && last.x === from.x && last.y === from.y) return
                if (polygon.length >= 1024) return show(t('Close the polygon first.', 'Сначала замкните многоугольник.'))
                polygon.push(from)
                return refresh()
            }
            drag = { from, pointer: event.pointerId, index: state.masks.length, shape: tool }
        }
        canvas.setPointerCapture(event.pointerId)
        refresh()
    }
    function updateDrag(event: PointerEvent) {
        if (!drag || drag.pointer !== event.pointerId) return
        const p = position(event)
        const { from, shape, index, anchor } = drag
        if (shape) {
            drag.tentative = [...state.masks, {shape, id: highId + 1, ...maskBounds([from, p])}]
        } else if (anchor) {
            drag.tentative = state.masks.map((m, i) => i === index ? resized(m, anchor, p) : m)
        } else {
            drag.tentative = translate(p.x - from.x, p.y - from.y)
        }
    }
    canvas.onpointermove = event => {
        if (!drag) return
        updateDrag(event)
        paint()
    }
    canvas.onpointerup = event => {
        if (!drag || drag.pointer !== event.pointerId) return
        updateDrag(event)
        const { from, tentative, shape, anchor, index } = drag
        drag = undefined
        const { width, height } = canvas.getBoundingClientRect()
        const p = position(event)
        if (!tentative || from.x === p.x && from.y === p.y) return refresh()
        if ((shape || anchor) && (tentative[index].width * width < 3 || tentative[index].height * height < 3)) {
            return refresh()
        }
        commit(tentative, shape ? [index] : selected)
    }
    canvas.onlostpointercapture = canvas.onpointercancel = event => {
        if (drag?.pointer === event.pointerId) cancelDraft()
    }
    root.onkeydown = event => {
        if (disposed || (event.target as HTMLElement).tagName === 'SELECT') return
        const handle = (action: () => void) => {
            event.preventDefault()
            event.stopPropagation()
            action()
        }
        if (event.key === 'Escape' && (previewId !== undefined || drag || polygon.length)) {
            handle(() => { previewId = undefined; cancelDraft() })
        }
        if (previewId !== undefined || drag || event.defaultPrevented) return
        if ((event.ctrlKey || event.metaKey) && (event.code === 'KeyZ' || event.key === 'z')) return handle(undo)
        if (polygon.length && event.key === 'Enter' && event.target === canvas) return handle(closePolygon)
        if (!selected.size || polygon.length) return
        if (event.key === 'Delete' || event.key === 'Backspace') return handle(remove)
        const x = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
        const y = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')
        if ((x || y) && event.target === canvas) {
            const step = event.shiftKey ? 10 : 1
            handle(() => commit(translate(x * step / image.naturalWidth, y * step / image.naturalHeight), selected))
        }
    }
    const observer = new ResizeObserver(resize)
    observer.observe(viewport)
    image.onload = () => {
        loaded = !!image.naturalWidth && !!image.naturalHeight
        failed = !loaded
        refresh()
    }
    image.onerror = () => {
        loaded = false
        failed = true
        refresh()
    }
    if (state.url) image.src = state.url
    refresh()
    return { dispose() {
        disposed = true
        observer.disconnect()
        image.onload = image.onerror = null
        state.busy = false
        root.remove()
    } }
}
