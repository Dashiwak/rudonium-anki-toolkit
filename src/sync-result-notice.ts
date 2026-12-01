// SPDX-License-Identifier: GPL-3.0-only
import { Notice } from 'obsidian'
import type { UiText } from './interface-language'

export function showSyncResultNotice(message: string, t: UiText, audit?: () => void, reviewDuplicate?: () => void,
    previewFile?: () => void): void {
    if (typeof document === 'undefined' || !audit && !reviewDuplicate && !previewFile) {
        new Notice(message, 9000)
        return
    }
    const fragment = createFragment()
    fragment.createDiv({ text: message, cls: 'rudonium-pre-line' })
    const actions = fragment.createDiv({ cls: 'rudonium-notice-actions' })
    const notice = new Notice(fragment, 15000)
    const action = (label: string, run: () => void, primary = false) => {
        const button = actions.createEl('button', { text: label, attr: { type: 'button' } })
        if (primary) button.classList.add('mod-cta')
        button.onclick = event => { event.stopPropagation(); notice.hide(); run() }
    }
    if (audit) action(t('Run Audit', 'Провести аудит'), audit, true)
    if (previewFile) action(t('Preview file export', 'Предпросмотр экспорта файла'), previewFile, !audit)
    if (reviewDuplicate) action(t('Review Duplicates', 'Проверить дубликаты'), reviewDuplicate)
}
