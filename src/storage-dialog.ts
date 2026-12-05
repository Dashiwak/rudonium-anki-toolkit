/*! SPDX-License-Identifier: GPL-3.0-only */
import { addStatusIcon, type StatusKind } from './status-notice'

export function storageStatus(element: HTMLElement, message: string, kind: StatusKind): void {
    element.empty()
    element.setAttribute('role', kind === 'error' ? 'alert' : 'status')
    const row = element.createSpan({ cls: 'rudonium-status-row' })
    addStatusIcon(row, kind)
    row.createSpan({ text: message, cls: 'rudonium-status-text' })
}

export function storageFooter(parent: HTMLElement): HTMLElement {
    return parent.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
}

export function storageExit(footer: HTMLElement, label: string, action: () => void): HTMLButtonElement {
    const button = footer.createEl('button', { text: label, attr: { type: 'button', 'data-rudonium-close-action': 'true' } })
    button.onclick = action
    return button
}
