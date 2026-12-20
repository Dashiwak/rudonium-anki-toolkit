/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Редактор правил преобразования полей при экспорте. Перед сохранением правило проверяется теми же
 * средствами, которыми оно будет применяться.
 */
import { Modal, Setting } from 'obsidian'
import type MyPlugin from '../main'
import { uiDiagnostic, uiFor } from './interface-language'
import type { UiText } from './interface-language'
import { validateExportRules } from './export-rules'
import type { ExportRule, ExportRuleField, ExportRuleFieldSource } from './export-rules'
import { confirmDiscardChanges } from './dialog-confirmation'
import { installModalLayout } from './modal-layout'
import type { SyncFolderProfile } from './sync-profiles'

type SaveRules = (rules: ExportRule[]) => Promise<void>

class ExportRulesModal extends Modal {
    private readonly rules: ExportRule[]
    private readonly invalid: boolean
    private busy = false
    private prompting = false
    private closed = false
    private readonly original: string

    constructor(private readonly plugin: MyPlugin, private readonly profile: SyncFolderProfile,
        private readonly saveRules: SaveRules, private readonly afterSave: () => void) {
        super(plugin.app)
        const rules = validateExportRules(profile.exportRules ?? [])
        this.invalid = !rules
        this.rules = rules ?? []
        this.original = JSON.stringify(this.rules)
    }

    onOpen(): void {
        this.modalEl.classList.add('rudonium-modal-58rem', 'rudonium-export-rule-window')
        installModalLayout(this, uiFor(this.plugin.settings))
        this.render()
    }

    close(): void {
        if (this.busy || this.prompting || this.closed) return
        if (this.original === JSON.stringify(this.rules)) { super.close(); return }
        this.prompting = true
        void confirmDiscardChanges(this.app, uiFor(this.plugin.settings)).then(discard => {
            if (discard && !this.closed) super.close()
        }).finally(() => { this.prompting = false })
    }

    onClose(): void {
        this.closed = true
        this.contentEl.empty()
    }

    private render(activeIndex?: number): void {
        const t = uiFor(this.plugin.settings)
        this.titleEl.setText(t(`Export Rules · ${this.profile.name}`, `Правила экспорта · ${this.profile.name}`))
        this.contentEl.empty()
        const help = this.contentEl.createEl('details', { cls: 'rudonium-form-help' })
        help.createEl('summary', { text: t('How rules work', 'Как работают правила') })
        help.createEl('p', { text: t(
            'Rules are checked from top to bottom for each parsed card. All specified conditions must match.',
            'Правила проверяются сверху вниз для каждой распознанной карточки. Должны совпасть все заданные условия.') })
        help.createEl('p', { text: t(
            'A deck written in the note takes priority. Existing Anki records keep their type; rules can only update matching records.',
            'Колода, указанная в заметке, имеет приоритет. Тип уже связанной записи сохраняется. Правило может обновить запись при совпадении типа.') })
        if (this.invalid) this.contentEl.createEl('p', { cls: 'rudonium-form-warning', attr: { role: 'alert' }, text: t(
            'The stored rules could not be read. You can replace them by saving this list.',
            'Сохранённые правила не удалось прочитать. Можно заменить их, сохранив этот список.') })
        const list = this.contentEl.createEl('fieldset', { cls: 'rudonium-rule-form' })
        const expand = this.rules.map((rule, index) => this.renderRule(list, rule, index, t))
        if (activeIndex !== undefined) expand[activeIndex]?.()
        else if (expand.length === 1) expand[0](false)
        if (!expand.length && !this.invalid) list.createEl('p', { cls: 'rudonium-form-context', text: t('No rules yet', 'Правил пока нет') })
        const status = this.contentEl.createEl('p', { attr: { role: 'status' } })
        const add = this.contentEl.createEl('button', { text: t('Add Rule', 'Добавить правило') })
        const footer = this.contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        const save = footer.createEl('button', { text: t('Save Rules', 'Сохранить правила'), cls: 'mod-cta' })
        const cancel = footer.createEl('button', { text: t('Cancel', 'Отмена'), attr: { 'data-rudonium-close-action': 'true' } })
        cancel.onclick = () => this.close()
        add.disabled = this.rules.length >= 64
        add.onclick = () => {
            if (this.busy || this.rules.length >= 64) return
            this.rules.push({ id: crypto.randomUUID(), name: '', fields: [], tags: [] })
            this.render(this.rules.length - 1)
        }
        save.onclick = async () => {
            if (this.busy) return
            const rules = validateExportRules(this.rules)
            if (!rules) {
                status.setText(t('Check each rule name and action. Every mapped target must be unique and have a valid source.',
                    'Проверьте название и действие каждого правила. Для каждого поля назначения нужен один допустимый источник.'))
                expand[this.rules.findIndex(rule => !validateExportRules([rule]))]?.()
                return
            }
            const invalid = rules.find(rule => rule.model && !Object.prototype.hasOwnProperty.call(this.plugin.fields_dict, rule.model) ||
                rule.model && rule.fields.some(field => !this.plugin.fields_dict[rule.model!]?.includes(field.target)))
            if (invalid) {
                status.setText(t(`Check the model and target fields of “${invalid.name}”.`,
                    `Проверьте модель и поля назначения правила «${invalid.name}».`))
                expand[rules.indexOf(invalid)]()
                return
            }
            this.busy = true
            status.setText(t('Saving rules…', 'Сохраняем правила…'))
            list.disabled = cancel.disabled = true
            save.disabled = true
            add.disabled = true
            try {
                await this.saveRules(rules)
                super.close()
                this.afterSave()
            } catch (error) {
                status.setText(uiDiagnostic(error, t))
            } finally {
                this.busy = false
                list.disabled = cancel.disabled = false
                save.disabled = false
                add.disabled = this.rules.length >= 64
            }
        }
    }

    private renderRule(parent: HTMLElement, rule: ExportRule, index: number, t: UiText): (focus?: boolean) => void {
        const panel = parent.createEl('details', { cls: 'rudonium-form-panel' })
        const summary = panel.createEl('summary')
        const title = summary.createEl('strong')
        const condition = summary.createEl('span')
        const describe = () => {
            title.setText(rule.name || t('New rule', 'Новое правило'))
            const filters = [rule.folder, rule.heading && '# ' + rule.heading,
                rule.property && rule.property.key + ' = ' + rule.property.value].filter(Boolean)
            condition.setText(filters.join(' · ') || t('All cards in this profile', 'Все карточки профиля'))
        }
        describe()
        const section = panel.createEl('section')
        const text = (name: string, current: string | undefined, change: (value: string) => void, placeholder = '') => {
            new Setting(section).setName(name).addText(input => input.setPlaceholder(placeholder).setValue(current ?? '')
                .onChange(value => { if (!this.busy) { change(value.trim()); describe() } }))
        }
        text(t('Rule name', 'Название правила'), rule.name, value => { rule.name = value })
        text(t('Folder path', 'Путь папки'), rule.folder, value => { rule.folder = value || undefined }, 'Knowledge/Places')
        text(t('Heading', 'Заголовок'), rule.heading, value => { rule.heading = value || undefined },
            t('A Markdown heading without #', 'Заголовок Markdown без #'))
        const updateProperty = (key: string, value: string) => { rule.property = key || value ? { key, value } : undefined }
        text(t('YAML property name', 'Имя свойства YAML'), rule.property?.key,
            value => updateProperty(value, rule.property?.value ?? ''), 'category')
        text(t('YAML property value', 'Значение свойства YAML'), rule.property?.value,
            value => updateProperty(rule.property?.key ?? '', value), 'dictionary')
        new Setting(section).setName(t('Anki note type', 'Тип записи Anki')).addDropdown(select => {
            select.addOption('', t('Use the parsed type', 'Использовать распознанный тип'))
            const models = [...new Set([...Object.keys(this.plugin.fields_dict), ...(rule.model ? [rule.model] : [])])].sort()
            for (const model of models) select.addOption(model, model)
            select.setValue(rule.model ?? '').onChange(value => { if (!this.busy) rule.model = value || undefined })
        })
        text(t('Target deck', 'Колода назначения'), rule.deck, value => { rule.deck = value || undefined })
        text(t('Additional tags', 'Дополнительные теги'), rule.tags.join(' '),
            value => { rule.tags = value.split(/\s+/u).filter(Boolean).map(tag => tag.replace(/^#/, '').replace(/\//g, '::')) },
            'dictionary de')
        for (const field of rule.fields) this.renderField(section, rule, field, t, index)
        const controls = section.createDiv({ cls: 'modal-button-container' })
        controls.classList.add('rudonium-wrap-controls')
        const addField = controls.createEl('button', { text: t('Map Field', 'Сопоставить поле') })
        addField.disabled = rule.fields.length >= 64
        addField.onclick = () => {
            if (this.busy || rule.fields.length >= 64) return
            rule.fields.push({ target: '', source: 'field', value: '' })
            this.render(index)
        }
        const move = (distance: number) => {
            if (this.busy || index + distance < 0 || index + distance >= this.rules.length) return
            const adjacent = index + distance
            this.rules[index] = this.rules[adjacent]
            this.rules[adjacent] = rule
            this.render(adjacent)
        }
        const up = controls.createEl('button', { text: t('Move Up', 'Выше') })
        up.disabled = index === 0
        up.onclick = () => move(-1)
        const down = controls.createEl('button', { text: t('Move Down', 'Ниже') })
        down.disabled = index === this.rules.length - 1
        down.onclick = () => move(1)
        const remove = controls.createEl('button', { cls: 'rudonium-form-remove', text: t('Remove Rule', 'Удалить правило') })
        remove.onclick = () => {
            if (this.busy) return
            this.rules.splice(index, 1)
            this.render(Math.min(index, this.rules.length - 1))
        }
        return (focus = true) => { panel.open = true; if (focus) summary.focus() }
    }

    private renderField(parent: HTMLElement, rule: ExportRule, field: ExportRuleField, t: UiText, index: number): void {
        const sourceTitle: Record<ExportRuleFieldSource, string> = {
            field: t('Parsed field', 'Поле карточки'),
            property: t('YAML property', 'Свойство YAML'),
            text: t('Fixed text', 'Заданный текст'),
        }
        new Setting(parent).setName(t('Field mapping', 'Сопоставление поля'))
            .addText(input => {
                input.inputEl.setAttribute('aria-label', t('Target field name', 'Имя поля назначения'))
                input.setPlaceholder(t('Target field', 'Поле назначения')).setValue(field.target)
                    .onChange(value => { if (!this.busy) field.target = value.trim() })
            })
            .addDropdown(select => {
                select.selectEl.setAttribute('aria-label', t('Value source', 'Источник значения'))
                for (const [value, label] of Object.entries(sourceTitle)) select.addOption(value, label)
                select.setValue(field.source).onChange(value => {
                    if (!this.busy && (value === 'field' || value === 'property' || value === 'text')) {
                        field.source = value
                        if (value !== 'text') field.value = field.value.trim()
                    }
                })
            })
            .addText(input => {
                input.inputEl.setAttribute('aria-label', t('Source name or text', 'Имя источника или текст'))
                input.setPlaceholder(t('Source name or text', 'Имя источника или текст')).setValue(field.value)
                    .onChange(value => { if (!this.busy) field.value = field.source === 'text' ? value : value.trim() })
            })
            .addButton(button => button.setButtonText(t('Remove', 'Убрать')).onClick(() => {
                if (this.busy) return
                rule.fields = rule.fields.filter(item => item !== field)
                this.render(index)
            }))
    }
}

export function openExportRulesEditor(plugin: MyPlugin, profile: SyncFolderProfile,
    save: SaveRules, afterSave: () => void): void {
    new ExportRulesModal(plugin, profile, save, afterSave).open()
}
