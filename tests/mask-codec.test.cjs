// SPDX-License-Identifier: GPL-3.0-only
'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {load} = require('./benchmark/migration-modules.cjs')
const api = load(['mask-codec'], {}).then(result => result['mask-codec'])

const rect = '{{c4::image-occlusion:rect:left=.1:top=.2:width=.3:height=.4:oi=1}}'
const ellipse = '{{c4::image-occlusion:ellipse:left=.125:top=.625:rx=.25:ry=.125:oi=1}}'
const polygon = '{{c8::image-occlusion:polygon:left=.124:top=.249:points=.125,.25 .375,.5 .125,.75:oi=1}}'

test('Image Occlusion keeps native absolute vertices, ellipse radii, ordinal gaps and card groups', async () => {
    const {decodeMasks, encodeMasks, normalizeMasks} = await api
    const raw = [rect, ellipse, polygon].join(' ')
    const {masks, hideAll} = decodeMasks(raw)
    assert.equal(hideAll, true)
    assert.deepEqual(Array.from(masks, m => m.id), [4, 4, 8])
    assert.equal(masks[1].width, .5)
    assert.equal(masks[1].height, .25)
    assert.equal(masks[2].left, .124)
    assert.equal(masks[2].points[0].x, .125)
    assert.equal(masks[2].points[2].y, .75)
    assert.equal(encodeMasks(masks, hideAll), raw)
    const hideOne = raw.replaceAll(':oi=1', '')
    assert.equal(encodeMasks(masks, false), hideOne)
    assert.equal(normalizeMasks(raw.replaceAll(':oi=1', ':oi=0')), hideOne)
    assert.equal(decodeMasks(hideOne).hideAll, false)
    for (const join of ['', ' ', '\n', '<br>', '<BR />', '&nbsp;', '</div><div>']) {
        assert.equal(normalizeMasks('<div>' + [rect, ellipse, polygon].join(join) + '<br></div>'), raw)
    }
})

test('Image Occlusion refuses a partial rewrite when any shape, coordinate or mode is unsafe', async () => {
    const {decodeMasks, encodeMasks, normalizeMasks} = await api
    for (const variant of [
        '', ' ', 'x', rect + 'x', rect + '{{c1::an ordinary cloze}}',
        rect.replace('c4','c0'), rect.replace('c4','c501'), rect.replace('c4','c04'),
        rect.replace('rect','text'), rect + ellipse.replace(':oi=1',''),
        rect.replace('left=.1','left=-1'), rect.replace('left=.1','left=.99'),
        rect.replace('width=.3','width=0'), rect.replace(':width=.3',''),
        rect.replace('height=.4','height=NaN'), rect.replace('height=.4','height=1e-4'),
        rect.replace('oi=1','oi=3'), rect.replace('oi=1','oi=1:oi=0'),
        rect.replace('oi=1','angle=30'), rect.replace('oi=1','__proto__=x'),
        rect + '<img src="a.png">', '<script>' + rect + '</script>',
        ellipse.replace('rx=.25','rx=.5'), polygon.replace(' .125,.75',''),
        polygon.replace('.375,.5','.125,.5'), polygon.replace('.375,.5','.375,.5,.5'),
        polygon.replace('.375,.5','1.1,.5'), polygon.repeat(900),
    ]) {
        assert.equal(decodeMasks(variant), undefined, variant.slice(0, 100))
        assert.equal(normalizeMasks(variant), undefined)
    }
    const mask = decodeMasks(rect).masks[0]
    assert.throws(() => encodeMasks([], true))
    for (const changes of [{id:0}, {id: 1.5}, {shape:'other'}, {width:NaN}, {top:Infinity}, {height:0}])
        assert.throws(() => encodeMasks([mask, {...mask,...changes}], false))
})

test('Canonical native mask fields stay stable across 1000 fractional resize and sync round trips', async () => {
    const {normalizeMasks, encodeMasks} = await api
    for (let i=1;i<=1000;i++) {
        const left = i/1002, top = i/2002
        const marker = encodeMasks([{shape: i%2?'rect':'ellipse',id:i%500+1,
            left,top,width:1-left,height:1-top}], i%3===0)
        assert.equal(normalizeMasks(marker), marker)
    }
})
