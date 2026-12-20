/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Показывает план очистки кеша и её результат. Список записей, которые можно убрать после проверки
 * хранилища, подготавливает cache-optimization.
 */
import { Modal } from 'obsidian'
import type MyPlugin from '../main'
import type { CacheOptimizationPlan } from './cache-optimization'
import { applyCacheOptimization, previewCacheOptimization } from './fast-scan'
import { uiDiagnostic, uiFor } from './interface-language'
import { installModalLayout } from './modal-layout'
import { storageFooter, storageExit, storageStatus } from './storage-dialog'
import { showStatusNotice } from './status-notice'

const activePreviews = new WeakMap<MyPlugin, CacheOptimizationModal>()
const pathLimit = 20

function formatBytes(bytes: number): string {
    if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MiB`
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
    return `${bytes.toLocaleString()} B`
}

function hasChanges({ summary }: CacheOptimizationPlan): boolean {
    return summary.hashes > 0 || summary.fileEntries > 0 || summary.idEntries > 0 || summary.mediaLinks > 0
}

class CacheOptimizationModal extends Modal {
    private closed = false
    private running = false
    private writing = false

    constructor(private readonly plugin: MyPlugin) {
        super(plugin.app)
    }

    onOpen(): void {
        const t = uiFor(this.plugin.settings)
        this.titleEl.setText(t('Optimize Cache', 'Оптимизация кэша'))
        this.modalEl.classList.add('rudonium-modal-38rem')
        installModalLayout(this, t)
        this.contentEl.classList.add('rudonium-maintenance')
        void this.run()
    }

    onClose(): void {
        this.closed = true
        if (!this.writing && activePreviews.get(this.plugin) === this) activePreviews.delete(this.plugin)
        this.contentEl.empty()
    }

    private showRecheck(): void {
        const t = uiFor(this.plugin.settings)
        this.contentEl.createEl('button', { text: t('Recheck', 'Проверить снова') }).onclick = () => { void this.run() }
    }

    private status(message: string, kind?: 'success' | 'error'): void {
        const status = this.contentEl.createEl('p', {
            text: message,
            attr: kind === 'error' ? { role: 'alert' } : { role: 'status', 'aria-live': 'polite' },
        })
        status.classList.add('rudonium-wrap-anywhere', 'rudonium-maint-summary')
        if (kind) storageStatus(status, message, kind)
    }

    private showResult(plan: CacheOptimizationPlan, applied: boolean): void {
        const t = uiFor(this.plugin.settings)
        const { summary, paths } = plan
        const changed = hasChanges(plan)
        this.contentEl.empty()
        this.status(applied
            ? changed ? t('Cache optimized.', 'Кэш оптимизирован.') : t('The cache is already up to date.', 'Кэш уже актуален.')
            : changed ? t('Review the obsolete cache entries before applying.', 'Сверьте список устаревших записей кэша перед удалением.') : t('There are no confirmed obsolete entries.', 'Подтверждённых устаревших записей нет.'), applied || !changed ? 'success' : undefined)
        const metrics: Array<[string, number]> = [
            [t('File hashes (MD5)', 'Хеши файлов (MD5)'), summary.hashes],
            [t('File metadata entries', 'Записи метаданных файлов'), summary.fileEntries],
            [t('Anki ID index entries', 'Записи индекса Anki ID'), summary.idEntries],
            [t('Media links to missing notes', 'Ссылки на медиа отсутствующих записей'), summary.mediaLinks],
        ]
        const breakdown = this.contentEl.createEl('details')
        breakdown.createEl('summary', { text: applied ? t('Removed entries', 'Удалённые записи') : t('Entries to remove', 'Записи для удаления') })
        const list = breakdown.createEl('ul', { cls: 'rudonium-maint-data' })
        for (const [label, count] of metrics) {
            const row = list.createEl('li')
            row.createSpan({ text: label })
            row.createEl('strong', { text: count.toLocaleString() })
        }
        this.contentEl.createEl('p', {
            cls: 'rudonium-maint-context', text: `${applied ? t('Cache index size', 'Размер индекса кэша') : t('Estimated cache index size', 'Оценка размера индекса кэша')} · ${formatBytes(summary.bytesBefore)} → ${formatBytes(summary.bytesAfter)}`,
        })
        if (summary.skipped) {
            this.contentEl.createEl('p', {
                text: t(`${summary.skipped.toLocaleString()} paths kept because their absence could not be confirmed.`, `Пути сохранены, так как их отсутствие не подтверждено: ${summary.skipped.toLocaleString()}.`),
            })
        }
        if (paths.length) {
            const details = this.contentEl.createEl('details')
            const heading = details.createEl('summary', { text: t('Obsolete paths', 'Устаревшие пути') })
            heading.createSpan({ cls: 'rudonium-maint-badge', text: paths.length.toLocaleString() })
            const pathList = details.createEl('ul')
            for (const path of paths.slice(0, pathLimit)) {
                pathList.createEl('li', { text: path }).classList.add('rudonium-wrap-anywhere')
            }
            if (paths.length > pathLimit) {
                pathList.createEl('li', { text: t(`And ${(paths.length - pathLimit).toLocaleString()} more paths`, `Остальные пути: ${(paths.length - pathLimit).toLocaleString()}`) })
            }
        }
        if (!applied && !changed) this.showRecheck()
        const footer = storageFooter(this.contentEl)
        if (!applied && changed) footer.createEl('button', { text: t('Apply', 'Очистить кэш от этих записей'), cls: 'mod-cta' }).onclick = () => { void this.run(plan) }
        storageExit(footer, !applied && changed ? t('Cancel', 'Отмена') : t('Close', 'Закрыть'), () => this.close())
    }

    private async run(plan?: CacheOptimizationPlan): Promise<void> {
        const t = uiFor(this.plugin.settings)
        if (this.running || this.closed) return
        this.running = true
        this.writing = Boolean(plan)
        this.contentEl.empty()
        this.status(plan ? t('Rechecking paths and saving the cache…', 'Повторная проверка путей и сохранение кэша…') : t('Checking cache paths across the vault…', 'Проверка путей в кэше хранилища…'))
        if (plan) this.status(t('You can hide this window. Cache optimization will continue.', 'Можно скрыть окно. Оптимизация кэша продолжится.'))
        storageExit(storageFooter(this.contentEl), plan ? t('Hide', 'Скрыть') : t('Cancel', 'Отмена'), () => this.close())
        try {
            const result = plan
                ? await applyCacheOptimization(this.plugin, plan)
                : await previewCacheOptimization(this.plugin)
            if (!this.closed) this.showResult(result, Boolean(plan))
            else if (plan) showStatusNotice(hasChanges(result) ? t('Cache optimized.', 'Кэш оптимизирован.') : t('The cache is already up to date.', 'Кэш уже актуален.'), t, 'success')
        } catch (error) {
            const message = uiDiagnostic(error, t)
            if (!this.closed) {
                this.contentEl.empty()
                this.status(message, 'error')
                this.showRecheck()
                storageExit(storageFooter(this.contentEl), t('Close', 'Закрыть'), () => this.close())
            } else if (plan) showStatusNotice(t(`Could not optimize the cache. ${message}`, `Не удалось оптимизировать кэш. ${message}`), t, 'error')
        } finally {
            this.running = this.writing = false
            if (this.closed && activePreviews.get(this.plugin) === this) activePreviews.delete(this.plugin)
        }
    }
}

export function openCacheOptimization(plugin: MyPlugin): void {
    if (activePreviews.has(plugin)) return
    const modal = new CacheOptimizationModal(plugin)
    activePreviews.set(plugin, modal)
    modal.open()
}
