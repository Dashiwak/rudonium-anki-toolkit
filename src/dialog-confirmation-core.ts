/*! SPDX-License-Identifier: GPL-3.0-only */
import { Modal, type App } from 'obsidian'
import type { UiText } from './interface-language'

export interface ConfirmationOptions {
    title: string
    message: string
    accept: string
    cancel: string
    destructive?: boolean
    signal?: AbortSignal
}

export function openDialogConfirmation(app: App, t: UiText, options: ConfirmationOptions,
    decorate: (modal: Modal, t: UiText) => void): Promise<boolean> {
    if (options.signal?.aborted) return Promise.resolve(false)
    return new Promise(resolve => {
        class Confirmation extends Modal {
            private accepted = false
            private readonly cancel = () => this.close()

            onOpen(): void {
                decorate(this, t)
                this.titleEl.setText(options.title)
                this.contentEl.createEl('p', { text: options.message, cls: ['rudonium-pre-wrap', 'rudonium-confirm-message'],
                    attr: options.destructive ? { role: 'alert' } : undefined })
                const footer = this.contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
                const yes = footer.createEl('button', { text: options.accept, attr: { type: 'button' },
                    cls: options.destructive ? 'rudonium-caution-action' : 'mod-cta' })
                yes.onclick = () => { this.accepted = !options.signal?.aborted; this.close() }
                const no = footer.createEl('button', { text: options.cancel,
                    attr: { type: 'button', 'data-rudonium-close-action': 'true' } })
                no.onclick = this.cancel
                options.signal?.addEventListener('abort', this.cancel, { once: true })
                no.focus()
            }
            onClose(): void {
                options.signal?.removeEventListener('abort', this.cancel)
                this.contentEl.empty()
                // Let Obsidian restore its focus first. A detached prompt may
                // leave focus on body even though the triggering field survived.
                if (!this.accepted && !options.signal?.aborted) void Promise.resolve().then(() => {
                    if (doc && doc.activeElement === doc.body && opener?.isConnected && typeof opener.focus === 'function')
                        opener.focus({ preventScroll: true })
                })
                resolve(this.accepted)
            }
        }
        const prompt = new Confirmation(app)
        const doc = prompt.modalEl?.ownerDocument
        const opener = doc?.activeElement as HTMLElement | null
        prompt.open()
    })
}
