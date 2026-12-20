// SPDX-License-Identifier: GPL-3.0-only
/**
 * Мастер строит выражение для формата по пользовательскому примеру. Число и порядок групп
 * определяют, в какие поля модели Anki попадут значения.
 */
import { Modal, Setting } from 'obsidian'
import type { App, DropdownComponent } from 'obsidian'
import type { UiText } from './interface-language'
import { installModalLayout } from './modal-layout'
import { confirmDiscardChanges } from './dialog-confirmation'
import { delimitedRule, formattedWizardSample, inferDelimitedFormat, readDelimitedRule } from './delimited-rule'
import { cardSeparatorVisible, hasCardFieldSeparators } from './id-marker-literals'
import { tutorialFieldValues } from './card-format-presets'
import { copyDisplayedText } from './copy-block'

export function addRegexpWizard(container: HTMLElement, app: App, t: UiText, fields: readonly string[],
    expression: () => string, accept: (pattern: string, sample: string | undefined, fieldCount: number) => void): () => void {
    const label = t('Regular expression wizard', 'Мастер регулярных выражений')
    const open = container.createEl('button', { text: label })
    open.type = 'button'
    open.disabled = fields.length < 2
    let dispose: (() => void) | undefined
    open.onclick = () => {
        if (dispose) return
        const lifetime = new AbortController()
        let prompting = false
        const dialog = new class extends Modal {
            close(): void {
                if (prompting || lifetime.signal.aborted) return
                if (baseline === snapshot()) { this.finish(); return }
                prompting = true
                void confirmDiscardChanges(app, t, lifetime.signal).then(discard => {
                    if (discard && !lifetime.signal.aborted) this.finish()
                }).finally(() => { prompting = false })
            }
            finish(): void {
                if (lifetime.signal.aborted) return
                lifetime.abort()
                super.close()
            }
            onClose(): void { lifetime.abort(); dispose = undefined; this.contentEl.empty() }
        }(app)
        dispose = () => dialog.finish()
        installModalLayout(dialog, t)
        dialog.titleEl.setText(label)
        const body = dialog.contentEl
        const prior = readDelimitedRule(expression())
        let count = prior && prior.count <= fields.length ? prior.count : 2
        let separator = prior?.separator ?? ':'
        let multiline = prior?.multiline === true
        let line = prior?.line
        let automatic = !!line
        let sampleEdited = false
        const example = () => {
            const values = tutorialFieldValues(t, count)
            if (multiline) values[count - 1] += '\n\n' + t('Second paragraph.', 'Второй абзац.')
            return formattedWizardSample({ count, separator, multiline: multiline || undefined, line }, values)
        }
        let sample = example()
        const snapshot = () => JSON.stringify([count, separator, multiline, line, sample, automatic])
        const baseline = snapshot()

        new Setting(body).setName(t('Detect format from sample', 'Определять формат по примеру'))
            .setDesc(t('Paste a card below. The wizard detects its list marker, separator and fields.',
                'Вставьте карточку в поле ниже. Мастер определит маркер списка, разделитель и количество полей.'))
            .addToggle(control => control.setValue(automatic).onChange(value => {
                automatic = value
                if (!automatic) line = undefined
                if (automatic && !sampleEdited && !prior && !multiline) {
                    sample = formattedWizardSample({ count, separator: '::', line: { marker: '-', spaced: true } }, tutorialFieldValues(t, count))
                    sampleInput.value = sample
                }
                render()
            }))
        const sampleRow = new Setting(body.createDiv({ cls: 'rudonium-wizard-sample' })).setName(t('Sample Markdown line', 'Пример строки Markdown'))
        let sampleInput: HTMLTextAreaElement
        sampleRow.addTextArea(control => {
            sampleInput = control.inputEl
            control.setValue(sample).onChange(value => { sampleEdited = true; sample = value; render() })
        })
        const manual = body.createDiv({ cls: 'rudonium-wizard-manual' })
        let layoutControl: DropdownComponent, countControl: DropdownComponent
        new Setting(manual).setName(t('Answer layout', 'Формат ответа')).addDropdown(control => {
            layoutControl = control
            control.addOption('line', t('Single line', 'Одна строка'))
                .addOption('block', t('Multiple paragraphs', 'Несколько абзацев'))
                .setValue(multiline ? 'block' : 'line').onChange(value => { multiline = value === 'block'; updateExample() })
        })
        new Setting(manual).setName(t('Number of fields', 'Количество полей')).addDropdown(control => {
            countControl = control
            for (let n = 2; n <= fields.length; n++) control.addOption(String(n), String(n))
            control.setValue(String(count)).onChange(value => { count = Number(value); updateExample() })
        })
        let separatorInput: HTMLInputElement
        const separatorRow = new Setting(manual).setName(t('Field separator', 'Разделитель полей'))
            .addText(control => { separatorInput = control.inputEl; control.setValue(separator).onChange(value => { separator = value; updateExample() }) })
        const preview = body.createDiv({ cls: 'rudonium-wizard-result', attr: { 'aria-live': 'polite' } })
        const details = body.createEl('details', { cls: 'rudonium-form-help' })
        const expressionLabel = t('Generated regular expression', 'Получившееся регулярное выражение')
        details.createEl('summary', { text: expressionLabel })
        const code = details.createEl('textarea', { cls: 'rudonium-wizard-expression', attr: { 'aria-label': expressionLabel } })
        code.readOnly = true
        code.spellcheck = false
        code.rows = 3
        const copy = details.createEl('button', { text: t('Copy expression', 'Скопировать выражение'), attr: { type: 'button' } })
        const copyStatus = details.createEl('p', { attr: { role: 'status' } })
        copy.onclick = async () => {
            const pattern = code.value
            if (!pattern) return
            try {
                await copyDisplayedText(pattern)
                if (code.value === pattern && !lifetime.signal.aborted) copyStatus.setText(t('Copied.', 'Скопировано.'))
            } catch {
                if (lifetime.signal.aborted || code.value !== pattern) return
                code.focus()
                code.select()
                copyStatus.setText(t('The expression is selected. Use the Copy command.', 'Выражение выделено. Используйте команду «Копировать».'))
            }
        }
        const actions = body.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        const use = actions.createEl('button', { text: t('Use this format', 'Использовать формат'), cls: 'mod-cta' })
        actions.createEl('button', { text: t('Cancel', 'Отмена'),
            attr: { 'data-rudonium-close-action': 'true' } }).onclick = () => dialog.close()
        function updateExample(): void {
            if (!sampleEdited) { sample = example(); sampleInput.value = sample }
            render()
        }
        function render(): void {
            preview.empty()
            copyStatus.setText('')
            const tooLong = sample.length > 16384
            const visible = cardSeparatorVisible(tooLong ? '' : sample)
            let inferenceError: string | undefined
            if (automatic && tooLong) inferenceError = t('Use a shorter sample.', 'Сократите пример.')
            else if (automatic) {
                const result = inferDelimitedFormat(sample, fields.length, visible)
                if ('format' in result) {
                    const format = result.format
                    count = format.count
                    separator = format.separator
                    multiline = !!format.multiline
                    line = format.line
                    countControl.setValue(String(count))
                    layoutControl.setValue(multiline ? 'block' : 'line')
                    separatorInput.value = separator
                } else {
                    inferenceError = result.error === 'fields' ? t('The sample has more fields than this Anki note type.',
                        'В примере больше полей, чем в этом типе записи Anki.') : result.error === 'ambiguous'
                        ? t('Several separators were found. Use one separator throughout, or choose the format manually.',
                            'Найдено несколько разделителей. Используйте один разделитель или задайте формат вручную.')
                        : t('Enter a card such as “- Question :: Answer”, or a complete :::anki block.',
                            'Введите карточку, например «- Вопрос :: Ответ», или полный блок :::anki.')
                }
            }
            manual.hidden = automatic
            layoutControl.setDisabled(automatic)
            countControl.setDisabled(automatic)
            separatorInput.disabled = automatic || (multiline && count === 2)
            separatorRow.setDesc(automatic ? '' : t('Enter literal characters, for example : or ||. Spaces around the separator are optional.',
                'Введите символы разделителя, например : или ||. Пробелы вокруг разделителя необязательны.'))
            sampleRow.setName(multiline ? t('Sample Markdown block', 'Пример блока Markdown') : t('Sample Markdown line', 'Пример строки Markdown'))
                .setDesc(multiline ? t('Put the question or header fields below :::anki. Write the last field underneath and end with ::: on its own line.',
                    'Под :::anki укажите вопрос или первые поля. Ниже напишите последнее поле с абзацами и завершите блок отдельной строкой :::.') : '')
            sampleInput.rows = multiline ? 8 : 3
            const pattern = inferenceError ? undefined : delimitedRule(count, separator, multiline, line)
            code.value = pattern ?? ''
            copy.disabled = use.disabled = !pattern
            use.onclick = null
            if (!pattern) {
                preview.setText(inferenceError ?? t('Enter a separator with no leading or trailing whitespace. The pattern must fit the export limit.',
                    'Введите разделитель без пробелов по краям. Выражение должно помещаться в лимит правила.'))
                return
            }
            // The manual controls define the expression. Only automatic detection depends on matching the sample.
            let matchedSample: string | undefined
            use.onclick = () => {
                if (prompting || lifetime.signal.aborted || use.disabled) return
                dialog.finish()
                accept(pattern, matchedSample, count)
            }
            if (tooLong) {
                preview.setText(t('The sample is too long to preview. You can shorten it or use the selected format.',
                    'Пример слишком длинный для просмотра. Сократите его или примените выбранный формат.'))
                return
            }
            const match = (multiline || !/[\r\n]/u.test(sample)) && new RegExp(pattern, 'm').exec(sample)
            const metadata = /^[ \t]*(?:[-*+][ \t]+)?(?:[Tt][Aa][Gg][Ss][ \t]*:|(?:<!--[ \t]*)?ID[ \t]*:)/u
            if (!match || match.index !== 0 || match[0].length !== sample.length || (!multiline && (metadata.test(sample) || !hasCardFieldSeparators(match, separator, visible)))) {
                if (automatic) {
                    copy.disabled = use.disabled = true
                    code.value = ''
                }
                const inferred = !automatic && !multiline && inferDelimitedFormat(sample, fields.length + 1, visible)
                let hint: string
                if (inferred && 'format' in inferred && inferred.format.separator === separator && inferred.format.count !== count) {
                    hint = t(`Fields in sample: ${inferred.format.count}. Selected: ${count}.`,
                        `Полей в примере: ${inferred.format.count}. Выбрано: ${count}.`) + ' ' + (inferred.format.count <= fields.length
                        ? t('Change the number of fields or edit the sample.', 'Измените количество полей или исправьте пример.')
                        : t('This note type has fewer fields. Edit the sample.', 'В типе записи меньше полей. Исправьте пример.'))
                } else {
                    hint = multiline ? t('Check the header fields, the nonempty first answer line and both block markers.',
                        'Проверьте поля первой строки, непустую первую строку ответа и обе границы блока.') :
                        t(`Enter one card line with ${count} nonempty fields separated by “${separator}”. Tags: and ID: are reserved.`,
                        `Введите одну строку карточки с ${count} непустыми полями через «${separator}». Строки Tags: и ID: служебные.`)
                }
                preview.setText(automatic ? hint : hint + ' ' + t('You can still use the selected format.', 'Выбранный формат можно применить.'))
                return
            }
            matchedSample = sample
            const values = match.slice(1)
            if (line?.marker) preview.createEl('p', { text: t(
                `Required prefix: “${line.marker}” followed by one space.`, `Начало строки: «${line.marker}» и один пробел.`) })
            const list = preview.createEl('dl')
            for (let i = 0; i < count; i++) {
                list.createEl('dt', { text: fields[i] })
                const value = list.createEl('dd', { text: values[i] })
                if (multiline) value.classList.add('rudonium-pre-wrap')
            }
        }
        render()
        dialog.open()
    }
    return () => dispose?.()
}
