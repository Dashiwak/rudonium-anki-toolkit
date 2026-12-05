/*! SPDX-License-Identifier: GPL-3.0-only */
import type { App } from 'obsidian'
import type { UiText } from './interface-language'
import { openDialogConfirmation, type ConfirmationOptions } from './dialog-confirmation-core'
import { installModalLayout } from './modal-layout'

export function confirmDialog(app: App, t: UiText, options: ConfirmationOptions): Promise<boolean> {
    return openDialogConfirmation(app, t, options, installModalLayout)
}

export function confirmDiscardChanges(app: App, t: UiText, signal?: AbortSignal): Promise<boolean> {
    return confirmDialog(app, t, {
        title: t('Discard unsaved edits?', 'Выйти без сохранения?'),
        message: t('The changes in this form have not been saved.', 'Изменения в этой форме ещё не сохранены.'),
        accept: t('Discard edits', 'Не сохранять'), cancel: t('Keep editing', 'Продолжить редактирование'),
        destructive: true, signal,
    })
}
