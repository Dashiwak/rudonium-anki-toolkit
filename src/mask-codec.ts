// SPDX-License-Identifier: GPL-3.0-only
/**
 * Native Anki Image Occlusion coordinates are fractions of the uncropped image.
 * An ordinal identifies a study card, not a row: several shapes can have the same
 * ordinal. Preserve gaps, order and grouping in both directions.
 */
export const MAX_MASK_ID = 500
export type MaskTool = 'rect' | 'ellipse' | 'polygon'
export interface MaskPoint { x: number; y: number }
export interface StudyMask {
    id: number
    shape: MaskTool
    left: number
    top: number
    width: number
    height: number
    /** Anki stores absolute normalized vertices, not offsets from left/top. */
    points?: MaskPoint[]
}

export function maskBounds(points: readonly MaskPoint[]): Pick<StudyMask, 'left' | 'top' | 'width' | 'height'> {
    let left = 1, top = 1, right = 0, bottom = 0
    for (const { x, y } of points) {
        left = Math.min(left, x)
        top = Math.min(top, y)
        right = Math.max(right, x)
        bottom = Math.max(bottom, y)
    }
    return { left, top, width: right - left, height: bottom - top }
}

function unit(n: number) {
    return Number.isFinite(n) && n >= 0 && n <= 1
}

function valid(mask: StudyMask): boolean {
    const { id, shape, left, top, width, height, points } = mask
    if (!Number.isInteger(id) || id < 1 || id > MAX_MASK_ID || !unit(left) || !unit(top) ||
        !unit(width) || !unit(height) || width < 1e-8 || height < 1e-8) return false
    if (shape !== 'polygon') return (shape === 'rect' || shape === 'ellipse') && points === undefined &&
        left + width <= 1 + 1e-9 && top + height <= 1 + 1e-9
    if (!points || points.length < 3 || points.length > 1024) return false
    let area = 0
    for (let i = 0; i < points.length; ++i) {
        const {x, y} = points[i], next = points[(i + 1) % points.length]
        if (!unit(x) || !unit(y)) return false
        area += x * next.y - y * next.x
    }
    return Math.abs(area) > 1e-12
}

function decimal(n: number): string {
    return n.toFixed(9).replace(/0+$/u, '').replace(/\.$/u, '').replace(/^0\./u, '.')
}

/** Generate only native mask markup. Labels and editor decorations never enter the Anki field. */
export function encodeMasks(masks: readonly StudyMask[], hideAll: boolean): string {
    if (!masks.length || !masks.every(valid)) throw new Error('Invalid image masks. / Проверьте маски изображения.')
    return masks.map(m => {
        let data = 'left=' + decimal(m.left) + ':top=' + decimal(m.top)
        if (m.shape === 'polygon') {
            data += ':points=' + m.points!.map(p => decimal(p.x) + ',' + decimal(p.y)).join(' ')
        } else if (m.shape === 'ellipse') {
            data += ':rx=' + decimal(m.width / 2) + ':ry=' + decimal(m.height / 2)
        } else {
            data += ':width=' + decimal(m.width) + ':height=' + decimal(m.height)
        }
        return '{{c' + m.id + '::image-occlusion:' + m.shape + ':' + data + (hideAll ? ':oi=1' : '') + '}}'
    }).join(' ')
}

function fraction(value?: string): number {
    return value !== undefined && /^(?:[01](?:\.\d{1,9})?|\.\d{1,9})$/u.test(value) ? Number(value) : NaN
}

function readShape(id: number, shape: MaskTool, data: string): { mask: StudyMask; hide: boolean } | undefined {
    const props = new Map<string, string>()
    for (const field of data.split(':')) {
        const i = field.indexOf('='), key = field.slice(0, i)
        if (i <= 0 || props.has(key)) return
        props.set(key, field.slice(i + 1))
    }
    const take = (key: string) => {
        const value = props.get(key)
        props.delete(key)
        return value
    }
    const left = fraction(take('left')), top = fraction(take('top'))
    const oi = take('oi')
    if (oi !== undefined && oi !== '1' && oi !== '0') return
    const hide = oi === '1'
    let mask: StudyMask
    if (shape === 'polygon') {
        const vertices = take('points')?.split(/ +/u)
        if (!vertices || vertices.length > 1024) return
        const points: MaskPoint[] = []
        for (const token of vertices) {
            const xy = token.split(',')
            if (xy.length !== 2) return
            points.push({x: fraction(xy[0]), y: fraction(xy[1])})
        }
        mask = { ...maskBounds(points), id, shape, left, top, points }
    } else {
        const width = shape === 'ellipse' ? 2 * fraction(take('rx')) : fraction(take('width'))
        const height = shape === 'ellipse' ? 2 * fraction(take('ry')) : fraction(take('height'))
        mask = { id, shape, left, top, width, height }
    }
    // Preserve unrecognized native content by refusing the entire operation, never a partial rewrite.
    if (props.size || !valid(mask)) return
    return { mask, hide }
}

/** Accept native Anki line breaks, but don't strip arbitrary HTML or silently drop unsupported objects. */
export function decodeMasks(raw: string): { masks: StudyMask[]; hideAll: boolean } | undefined {
    if (typeof raw !== 'string' || raw.length > 65536) return
    const value = raw.replace(/<br\s*\/?>|<\/?(?:div|p)>|&nbsp;/giu, ' ').trim()
    const token = /\{\{c([1-9]\d{0,2})::image-occlusion:(rect|ellipse|polygon):([^{}<>\r\n]+)\}\}\s*/uy
    const masks: StudyMask[] = []
    let hideAll: boolean | undefined
    while (token.lastIndex < value.length) {
        const hit = token.exec(value)
        if (!hit) return
        const part = readShape(Number(hit[1]), hit[2] as MaskTool, hit[3])
        if (!part || hideAll !== undefined && hideAll !== part.hide) return
        hideAll = part.hide
        masks.push(part.mask)
    }
    return hideAll === undefined ? undefined : { masks, hideAll }
}

export function normalizeMasks(raw: string): string | undefined {
    const parsed = decodeMasks(raw)
    return parsed && encodeMasks(parsed.masks, parsed.hideAll)
}
