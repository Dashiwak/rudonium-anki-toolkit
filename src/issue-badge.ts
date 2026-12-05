/*! SPDX-License-Identifier: GPL-3.0-only */
import type { UiText } from './interface-language'
import { issueCode, issueExplanation, issueKinds, issueTitle, type SyncIssueKind } from './sync-outcome'
export { issueCode }

export function renderIssueCode(parent: HTMLElement, code: number | undefined, t: UiText): HTMLElement | undefined {
    if (code === undefined) return
    const badge = parent.createEl('span', { cls: 'rudonium-issue-code', text: t('Error code: ', 'Код ошибки: ') })
    badge.createEl('b', { cls: 'rudonium-issue-number', text: String(code) })
    const kind = (Object.keys(issueKinds) as SyncIssueKind[]).find(candidate => issueCode(candidate) === code)
    if (kind) badge.setAttribute('aria-description', issueExplanation(kind, t))
    return badge
}

/** The code stays beside its type even when a long title wraps to a second line. */
export function renderIssueHeading(parent: HTMLElement, kind: SyncIssueKind, t: UiText, action?: string): void {
    parent.classList.add('rudonium-issue-heading')
    parent.createEl('strong', { text: issueTitle(kind, t) })
    renderIssueCode(parent, issueCode(kind), t)
    if (action) parent.createSpan({ cls: 'rudonium-issue-action-context', text: action })
}
