// SPDX-License-Identifier: GPL-3.0-only
import { Modal, Notice } from 'obsidian'
import type MyPlugin from '../main'
import { uiFor } from './interface-language'
import { installModalLayout } from './modal-layout'
import { requireExpectedAnkiProfile } from './anki-profile'
import { openSyncChangeHistory } from './sync-change-history-ui'

/** This dialog never retries a write. Rebuild the preview from the current sources and
 * the pinned profile. A previous confirmation cannot authorize a different change. */
export function audioResumeDialog(plugin: MyPlugin, files: string[], profile: string, names: string[],
    release: () => void, preview: (paths: ReadonlySet<string>) => Promise<void>): Modal {
    const t = uiFor(plugin.settings)
    const paths = new Set(files)
    const verified = [...new Set(names)]
    const mode = !!plugin.settings.BIDIRECTIONAL_SYNC
    class Resume extends Modal {
        private stopped = new AbortController()

        onOpen(): void {
            this.titleEl.setText(t('Sync interrupted', 'Синхронизация прервана'))
            this.modalEl.classList.add('rudonium-modal-38rem')
            installModalLayout(this, t)
            const root = this.contentEl
            const summary = (values: string[]) => values.slice(0, 2).join(', ') +
                (values.length > 2 ? '  +' + (values.length - 2) : '')
            root.createDiv({cls:'rudonium-resume-source', text: profile + ' · ' + summary([...paths])})
            const items = root.createDiv({cls:'rudonium-resume-items'})
            const complete = items.createDiv({cls:'rudonium-resume-row'})
            complete.createSpan({text: '✓ ' + summary(verified)})
            complete.createEl('strong', {text:t('Audio verified', 'Аудио проверено')})
            const pending = items.createDiv({cls:'rudonium-resume-row'})
            pending.createSpan({text:t('Updating fields', 'Обновление полей')})
            pending.createEl('strong', {text:t('Unconfirmed', 'Нет подтверждения')})
            root.createDiv({text:t('Check the current fields and files in a new preview.',
                'Перед продолжением проверим файлы и поля в новом предпросмотре.')})
            root.createDiv({cls:'rudonium-audio-hint',text:t('Matching files will be reused.', 'Совпадающие файлы повторно передавать не будем.')})
            const actions = root.createDiv({cls:'rudonium-resume-actions'})
            actions.createEl('button',{text:t('Open log','Открыть журнал')}).onclick = () => {
                this.close()
                openSyncChangeHistory(plugin)
            }
            const apply = actions.createEl('button',{cls:'mod-cta',text:t('Check and continue','Проверить и продолжить')})
            actions.createEl('button',{text:t('Later','Позже')}).onclick = () => this.close()
            apply.onclick = async () => {
                const signal = this.stopped.signal
                if (apply.disabled || signal.aborted) return
                apply.disabled = true
                try {
                    await requireExpectedAnkiProfile(plugin, profile, signal)
                    if (signal.aborted) return
                    if (!!plugin.settings.BIDIRECTIONAL_SYNC !== mode || !paths.size ||
                        [...paths].some(path => !plugin.app.vault.getFileByPath(path))) throw Error()
                } catch {
                    if (!signal.aborted) {
                        new Notice(t('Check the profile, sync mode and files before retrying.',
                            'Проверьте профиль, режим синхронизации и файлы перед повтором.'))
                        apply.disabled = false
                    }
                    return
                }
                this.close()
                try { await preview(paths) }
                catch { new Notice(t('Open a new sync preview.', 'Откройте предпросмотр синхронизации заново.')) }
            }
        }

        onClose(): void {
            this.stopped.abort()
            this.contentEl.empty()
            release()
        }
    }
    return new Resume(plugin.app)
}
