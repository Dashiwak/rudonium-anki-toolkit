// SPDX-License-Identifier: GPL-3.0-only
/** One source-editor command for all four study rules. The only write here is an undoable
 * editor replacement. Card creation in Anki stays in the normal reviewed export path. */
import { FuzzySuggestModal, MarkdownView, Modal, Notice } from 'obsidian'
import type { Editor, TFile } from 'obsidian'
import type MyPlugin from '../main'
import { audioRule, readAudioRow, formatAudioRow, DraftAudio, supplyAudioEmbeds, stopVaultAudio } from './audio-editor'
import type { AudioRule } from './audio-editor'
import type { StudyText } from './study-create-fields'
import { requireExpectedAnkiProfile } from './anki-profile'
import { readAnkiDeckKind } from './anki-study-state'
import { ankiIdNumberTokens, parseAnkiIdMarker } from './anki-id-marker'
import { archivedCardRanges } from './archived-card'
import { editorPreviewMetadata } from './card-preview-metadata'
import { presetStartGuard, wizardStartGuard } from './card-export-diagnostics'
import { escapeRegex, OBS_DISPLAY_CODE_REGEXP, OBS_CODE_REGEXP, OBS_DISPLAY_MATH_REGEXP, OBS_INLINE_MATH_REGEXP } from './constants'
import { cursorConfiguration } from './cursor-card'
import { parentFolderPath, resolveFolderDeck } from './deck-routes'
import { confirmDialog, confirmDiscardChanges } from './dialog-confirmation'
import { exportRuleMatcher } from './export-rules'
import { uiFor, uiDiagnostic } from './interface-language'
import type { UiText } from './interface-language'
import { findMarkdownSyntaxSpans, frontmatterBounds, sameEditorText } from './markdown-pipeline'
import { decodeMasks, encodeMasks } from './mask-codec'
import { mountMaskEditor } from './mask-editor'
import type { MaskState } from './mask-editor'
import { installModalLayout } from './modal-layout'
import { cardAtOffset, parsePortableMarkdown, portableCardExportRule, readDeckDirective } from './portable-parser'
import { settingToData } from './setting-to-data'
import { mountStudyCloze, mountStudyPair } from './study-create-fields'
import { appendTextMark, printTextDraft, studyPlacement } from './study-create-text'
import { formatStudyRow, readStudyRow, studyRule } from './study-rules'
import type { StudyOptions } from './study-rules'
import { readSuspendLine } from './suspend-label'
import { auditRead, readSyncAuditDeckNames } from './sync-audit'
import { activeExportRules } from './sync-profiles'

interface Choice {model:string; options:StudyOptions | AudioRule}
function readChoice(options: StudyOptions | AudioRule, line:string) {
    return options.kind==='audio-field' ? readAudioRow(options,line) : readStudyRow(options,line)
}

const imageName = /\.(?:png|jpe?g|gif|webp|bmp|svg)$/iu

function caption({model,options}: Choice, t: UiText): string {
    if (options.kind==='audio-field') return model + t(' · three fields',' · три поля')
    return ({
        basic:t('Basic','Обычная'), reverse:t('With reverse','С обратной'),
        cloze:t('Text gaps','Пропуски в тексте'), image:t('Masks','Маски'),
    })[options.kind] + ' · ' + model
}

function countLabel(n: number, t: UiText): string {
    if (!n) return ''
    const form = n % 100 >= 11 && n % 100 <= 14 ? 'карточек' :
        n % 10 === 1 ? 'карточка' : [2,3,4].includes(n % 10) ? 'карточки' : 'карточек'
    return t('1 note · ' + n + (n===1?' card':' cards'), '1 запись · ' + n + ' ' + form)
}

function embeddedPath(line: string): string | undefined {
    const link = /^!\[\[([^\[\]\r\n|#]+)\]\]$/u.exec(line)?.[1]
    if (link && imageName.test(link)) return link
}

/** Keep a Markdown alt text or an Obsidian display alias intact. For these source forms
 * the editor adds a new study row directly below the original image instead of rewriting it. */
function sourceEmbed(line: string): string | undefined {
    if (embeddedPath(line)) return line
    const alias = /^!\[\[([^\[\]\r\n|#]+)\|[^\[\]\r\n]+\]\]$/u.exec(line)?.[1]
    let name = alias
    if (!name) {
        const ref = /^!\[[^\[\]\r\n]*\]\((?:<([^<>\r\n]+)>|([^\r\n]+))\)$/u.exec(line)
        if (!ref) return
        try {name=decodeURIComponent(ref[1] ?? ref[2])} catch {return}
    }
    if (imageName.test(name) && !/[:#<>\[\]|\r\n]/u.test(name) && !name.startsWith('/')) return '![['+name+']]'
}

function resolveImage(plugin: MyPlugin, path:string, embedded:string) {
    const name = embeddedPath(embedded)
    return name && plugin.app.metadataCache.getFirstLinkpathDest(name,path) || undefined
}

function picker(plugin: MyPlugin, choose: (file:TFile)=>void) {
    class PickImage extends FuzzySuggestModal<TFile> {
        getItems():TFile[] {return this.app.vault.getFiles().filter(f=>imageName.test(f.name))}
        getItemText(item:TFile) {return item.path}
        onChooseItem(item:TFile) {choose(item)}
    }
    const modal = new PickImage(plugin.app)
    modal.setPlaceholder(uiFor(plugin.settings)('Choose an image in the vault…','Выберите изображение в хранилище…'))
    modal.open()
    return modal
}

function route(plugin: MyPlugin, path:string, source:string, offset:number, t:UiText) {
    const s = plugin.settings, syntax = s.Syntax
    const code = findMarkdownSyntaxSpans(source,OBS_DISPLAY_CODE_REGEXP,OBS_CODE_REGEXP,OBS_DISPLAY_MATH_REGEXP,OBS_INLINE_MATH_REGEXP)
    const hidden = code.code.concat(code.math)
    const pattern = (name:string) => new RegExp('^'+escapeRegex(name)+'(?:\\n|: )(.*)','m')
    const deck = pattern(syntax['Target Deck Line'])
    const frozen = syntax['Frozen Fields Line'] && new RegExp(escapeRegex(syntax['Frozen Fields Line']) +
        ' - (.*?):\\n((?:[^\\n][\\n]?)+)', 'g')
    const protectedAt = wizardStartGuard(source,hidden,[deck,pattern(syntax['File Tags Line']),frozen || undefined])
    if (protectedAt(offset) || archivedCardRanges(source).some(r=>r.start<=offset && offset<r.end))
        throw new Error(t('Choose a line in the body of the note.', 'Выберите строку в основном тексте заметки.'))
    const explicit = readDeckDirective(source, deck)
    const rule = exportRuleMatcher(activeExportRules(s) ?? [],path,source,frontmatterBounds(source),
        ()=>presetStartGuard(source,hidden))(offset)?.rule
    const folder = resolveFolderDeck(parentFolderPath(path),s.Defaults.Deck,s.FOLDER_DECKS,s.FOLDER_DEFAULT_DECKS)
    return {deck:explicit?.deck ?? rule?.deck ?? folder.deck, fixed: !!explicit || !!rule?.deck || !syntax['Target Deck Line']}
}

function linkedId(source:string, end:number, plugin:MyPlugin):number|undefined {
    const after = source.slice(end).split(/\r?\n/u,4)
    let i = /^Tags:[ \t]/u.test(after[1]) ? 2 : 1
    if (readSuspendLine(after[i],plugin.settings.Syntax)) i++
    const line = after[i] ?? ''
    const id = parseAnkiIdMarker(line)?.id
    if (!id && /^(?:<!--[ \t]*)?ID:/iu.test(line.trim()))
        throw new Error(uiFor(plugin.settings)('Check the existing ID before editing.', 'Перед изменением проверьте существующий ID.'))
    return id
}

function openCreator(plugin: MyPlugin, editor: Editor, view: MarkdownView, onClosed:()=>void, attachment?: TFile) {
    const {app} = plugin, t = uiFor(plugin.settings), file = view.file
    if (!file || view.getMode() !== 'source') throw new Error(t('Switch to editing mode.', 'Перейдите в режим редактирования.'))
    const path = file.path, source = editor.getValue(), initial = cursorConfiguration(plugin)
    const choices: Choice[] = []
    for (const [model, expression] of Object.entries(plugin.settings.CUSTOM_REGEXPS ?? {})) {
        const options = studyRule(expression) ?? audioRule(expression, plugin.fields_dict[model])
        if (options && Object.hasOwn(plugin.fields_dict,model) && plugin.fields_dict[model].length >= 2)
            choices.push({model, options})
    }
    if (!choices.length) throw new Error(t('Add a study rule in Quick Start.', 'Добавьте правило в окне «Быстрый старт».'))
    let from = editor.getCursor('from'), to = editor.getCursor('to')
    if (attachment) {
        const visible = source.split('\n').flatMap((raw,i) => {
            const embed = sourceEmbed(raw) ?? /^@image .+ (!\[\[[^\[\]\r\n]+\]\])$/u.exec(raw)?.[1]
            return embed && resolveImage(plugin,path,embed)?.path === attachment.path ? [i] : []
        })
        if (!visible.includes(from.line) && visible.length !== 1)
            throw new Error(t('Place the cursor on a separate image line.', 'Поставьте курсор на отдельную строку с изображением.'))
        from = to = {line:visible.includes(from.line) ? from.line : visible[0],ch:0}
    }
    const line = editor.getLine(from.line)
    if (to.line === from.line+1 && to.ch === 0) to = {line:from.line,ch:line.length}
    if (from.line !== to.line) throw new Error(t('Select one line of text.', 'Выделите одну строку текста.'))
    const offset = editor.posToOffset({line:from.line,ch:0})
    const destination = route(plugin,path,source,offset,t)
    const hits = choices.flatMap(choice=>{
        const pair = readChoice(choice.options,line)
        return pair ? [{choice,pair}] : []
    })
    const existing = hits[0]
    const id = linkedId(source,offset+line.length,plugin)
    if (hits.length>1 || !existing && (id || /^@(?:image|cloze) /u.test(line) || line.includes('{{c') || parseAnkiIdMarker(line)))
        throw new Error(t('Check the rule and existing ID before editing this line.', 'Проверьте правило и ID перед изменением строки.'))
    const lineImage = sourceEmbed(line)
    const selection = line.slice(from.ch, to.ch)
    const preferred = existing?.choice ?? choices.find(c=>c.options.kind === (lineImage ? 'image' : selection ? 'cloze' : 'basic')) ?? choices[0]
    if (lineImage && !existing && preferred.options.kind !== 'image')
        throw new Error(t('Set up the image mask rule in Cards.', 'Настройте правило масок в разделе «Карточки».'))
    let rule = preferred
    const editing = !!existing || !!lineImage
    const text: StudyText = existing ? {front: existing.pair[0], back:existing.pair[1],sound:existing.pair[2]} : {front: selection.trim(),back:''}
    let partial = false
    const cloze = {...text}
    if (!editing && selection && line.trim()===line && !line.startsWith('#') && (from.ch || to.ch !== line.length)) {
        const marked = appendTextMark({text:line,marks:[]},from.ch,to.ch)
        if (marked) {cloze.front=printTextDraft(marked);partial=true}
    }
    const originalImage = existing?.choice.options.kind === 'image' ? existing.pair[1] : lineImage ?? ''
    const originalMasks = originalImage && existing ? decodeMasks(existing.pair[0]) : undefined
    const imageOptions = choices.map(c=>c.options).find((o): o is StudyOptions=>o.kind==='image')
    const sourceImage = resolveImage(plugin,path,originalImage)
    let image = sourceImage
    if (originalImage && !image) throw new Error(t('Image not found in the vault.', 'Изображение не найдено в хранилище.'))
    const masks: MaskState = {
        file:image?.path ?? '', url:image ? app.vault.getResourcePath(image) : '',
        tool:imageOptions?.tool ?? 'rect',hideAll:originalMasks?.hideAll ?? imageOptions?.hideAll ?? false,masks:originalMasks?.masks ?? [],
    }
    const imageRevision = () => JSON.stringify([image?.path,image?.stat?.mtime,image?.stat?.size])
    let revision = imageRevision()
    const maskSnapshot = () => JSON.stringify([masks.file,masks.masks,masks.hideAll])
    const originalSnapshot = maskSnapshot()
    const life = new AbortController(), signal = life.signal
    const sound = new DraftAudio(app,path,t,signal)
    let dirty = false, confirming = false, saving = false
    let tools: ReturnType<typeof mountMaskEditor> | undefined
    let chooser: ReturnType<typeof picker> | undefined
    class Composer extends Modal {
        close():void {
            if (confirming || saving) return
            if (!dirty && maskSnapshot()===originalSnapshot) return super.close()
            confirming=true
            void confirmDiscardChanges(this.app,t,signal).then(done=>{if(done && !signal.aborted)super.close()})
                .finally(()=>{confirming=false})
        }
        finish():void {super.close()}
        onClose():void {
            life.abort()
            chooser?.close()
            tools?.dispose()
            stopVaultAudio(this.contentEl)
            this.contentEl.empty()
            onClosed()
        }
    }
    const modal = new Composer(app)
    installModalLayout(modal,t)
    modal.modalEl.classList.add('rudonium-modal-56rem','rudonium-study-window')
    modal.titleEl.setText(existing?t('Edit card','Изменить карточку'):t('Create card','Создать карточку'))
    const body = modal.contentEl
    const top = body.createDiv({cls:'rudonium-study-top'})
    const select = top.createEl('label',{text:t('Rule','Правило')}).createEl('select')
    for (const choice of choices) select.createEl('option',{text:caption(choice,t),value:choice.model})
    select.value = preferred.model
    // A row that already belongs to one model must never be rebound accidentally.
    select.disabled = editing || choices.length<2
    const deck = top.createEl('label',{text:t('Deck','Колода')}).createEl('select')
    deck.createEl('option',{value:destination.deck,text:destination.deck})
    deck.disabled = true
    if (destination.fixed) deck.title=t('The destination is set by this note or export rule.', 'Колода задана в заметке или правиле экспорта.')
    let deckProfile: string|undefined
    const deckHint = body.createEl('small',{cls:'rudonium-study-hint'})
    const workspace = body.createDiv({cls:'rudonium-study-space'})
    const status = body.createDiv({cls:'rudonium-study-error',attr:{role:'alert'}})
    const footer = body.createDiv({cls:['modal-button-container','rudonium-dialog-footer']})
    const summary = footer.createEl('strong',{cls:'rudonium-study-count',attr:{'aria-live':'polite'}})
    const save = footer.createEl('button',{cls:'mod-cta',text:existing?t('Save card','Сохранить карточку'):t('Insert in note','Вставить в заметку')})
    footer.createEl('button',{text:t('Cancel','Отмена'),attr:{'data-rudonium-close-action':'true'}}).onclick=()=>modal.close()
    deck.onchange=()=>{
        dirty=true
        deckHint.setText(deck.value === destination.deck ? '' : t('This deck applies to the entire note.', 'Колода изменится для всей заметки.'))
    }
    if (!destination.fixed) void (async()=>{
        try {
            const profile = await requireExpectedAnkiProfile(plugin,undefined,signal)
            const names = await readSyncAuditDeckNames(signal,5000)
            await requireExpectedAnkiProfile(plugin,profile,signal)
            if (signal.aborted) return
            deckProfile=profile
            for (const name of names) if (name!==destination.deck) deck.createEl('option',{value:name,text:name})
            deck.disabled=deck.options.length<=1
        } catch { /* Offline drafting leaves the existing route untouched. */ }
    })()

    function validate(n:number, changed:boolean) {
        dirty ||= changed
        status.setText('')
        summary.setText(countLabel(n,t))
        save.disabled=saving || !n
    }
    function serialize(options:StudyOptions | AudioRule, pair:StudyText) {
        const a=pair.front.trim(), b=pair.back.trim()
        return options.kind==='audio-field' ? formatAudioRow(options,[a,b,pair.sound?.trim() ?? ''],existing ? line : undefined) :
            formatStudyRow(options,a,b)
    }
    function render() {
        tools?.dispose()
        tools=undefined
        stopVaultAudio(workspace)
        workspace.empty()
        workspace.classList.remove('rudonium-study-columns')
        if (rule.options.kind==='image') {
            masks.onChange=()=>validate(masks.busy ? 0 : new Set(masks.masks.map(m=>m.id)).size,false)
            const choose = () => {
                chooser=picker(plugin, file=>{
                    if (signal.aborted || image===file || rule.options.kind!=='image') return
                    void (async()=>{
                        if (masks.masks.length && !await confirmDialog(app,t,{
                            title:t('Replace image?', 'Заменить изображение?'),
                            message:t('The current masks will be removed from this draft.', 'Текущие маски будут удалены из черновика.'),
                            accept:t('Replace', 'Заменить'),cancel:t('Cancel','Отмена'),destructive:true,signal,
                        })) return
                        if (signal.aborted) return
                        image=file
                        revision=imageRevision()
                        masks.file=file.path
                        masks.url=app.vault.getResourcePath(file)
                        masks.masks=[]
                        dirty=true
                        render()
                    })()
                })
            }
            if (image) tools=mountMaskEditor(workspace,masks,t,choose)
            else workspace.createEl('button',{text:t('Choose image…','Выбрать изображение…')}).onclick=choose
            masks.onChange()
        } else if (rule.options.kind==='cloze') mountStudyCloze(workspace,t,cloze,file.name,validate,sound)
        else mountStudyPair(workspace,t,text,rule.options.kind==='reverse',validate,sound,
            rule.options.kind==='audio-field' ? rule.options.fields : undefined,values=>serialize(rule.options,values))
    }
    select.onchange=()=>{
        rule=choices.find(c=>c.model===select.value) ?? preferred
        render()
    }
    function current() {
        const split = app.workspace.getLeavesOfType('markdown').some(({view:other})=>other!==view &&
            other instanceof MarkdownView && other.file===file && other.getMode()==='source' &&
            !sameEditorText(other.getViewData(),other.data) && !sameEditorText(other.editor.getValue(),source))
        if (signal.aborted || split || view.file!==file || file.path!==path || app.vault.getAbstractFileByPath(path)!==file ||
            app.workspace.getActiveViewOfType(MarkdownView)!==view || view.getMode()!=='source' || view.editor!==editor ||
            source!==editor.getValue() || cursorConfiguration(plugin)!==initial ||
            rule.options.kind==='image' && (!image || revision!==imageRevision() || app.vault.getAbstractFileByPath(masks.file)!==image))
            throw new Error(t('The source or settings changed. Reopen this card.', 'Заметка или настройки изменились. Откройте карточку заново.'))
    }
    async function commit() {
        current()
        const kind=rule.options.kind
        if (kind==='image' && (masks.busy || !image)) throw new Error(t('Finish the mask first.', 'Завершите разметку маски.'))
        const pair=kind==='image' ? {front:encodeMasks(masks.masks,masks.hideAll),
            back: (!lineImage || lineImage===line) && image?.path===resolveImage(plugin,path,originalImage)?.path ? originalImage : '![['+masks.file+']]'} :
            kind==='cloze' ? cloze : text
        const value = serialize(rule.options,pair)
        sound.check(value)
        if (choices.some(c=>c!==rule && readChoice(c.options,value)))
            throw new Error(t('Two rules match this row. Change the separator.', 'Строке подходят два правила. Измените разделитель.'))
        let directive=''
        if (deck.value!==destination.deck) {
            if (!deckProfile || destination.fixed || !deck.value.trim() || /[\r\n]/u.test(deck.value)) return
            if (!await confirmDialog(app,t,{title:t('Change this note’s deck?', 'Изменить колоду заметки?'),
                message:t('All cards in this file will use ', 'Все карточки этого файла перейдут в колоду ')+deck.value+'.',
                accept:t('Change deck','Изменить колоду'),cancel:t('Cancel','Отмена'),signal})) return
            await requireExpectedAnkiProfile(plugin,deckProfile,signal)
            const verified = await readAnkiDeckKind(deck.value,(action,params)=>auditRead(action,params,signal,5000))
            await requireExpectedAnkiProfile(plugin,deckProfile,signal)
            if (verified!=='ordinary') throw new Error(t('Choose an ordinary deck.', 'Выберите обычную колоду.'))
            directive=plugin.settings.Syntax['Target Deck Line']+': '+deck.value
        }
        const replace=!!existing || lineImage===line && image===sourceImage || partial && kind==='cloze'
        // An unrelated image must not consume selected prose.
        const edit=studyPlacement(line,from.ch,kind==='image' ? from.ch : to.ch,replace,value,directive)
        const begin=offset + edit.from, end=offset + edit.to, at=begin + edit.relative
        const next=source.slice(0,begin)+edit.insert+source.slice(end)
        const ids=ankiIdNumberTokens(source)
        if (JSON.stringify(ids)!==JSON.stringify(ankiIdNumberTokens(next)))
            throw new Error(t('The edit would change an ID.', 'Изменение затронет ID записи.'))
        // Require the real exporter to recognize the proposed row at exactly this offset.
        const data=await settingToData(app,plugin.settings,plugin.fields_dict,[])
        const metadata=editorPreviewMetadata(next,app.metadataCache.getCache(path))
        supplyAudioEmbeds(metadata,next,at,value)
        if (kind==='image') {
            const position = (i:number)=>{const head=next.slice(0,i);return {offset:i,line:head.split('\n').length-1,col:i-head.lastIndexOf('\n')-1}}
            const i=at+value.lastIndexOf(pair.back)
            metadata.embeds=[...(metadata.embeds ?? []),{link:pair.back.slice(3,-2),original:pair.back,position:{start:position(i),end:position(i+pair.back.length)}}]
        }
        const scan=await parsePortableMarkdown(app,data,file,next,ids,{preview:true,syntax:plugin.settings.Syntax,metadata,regexpOptions:{signal}})
        const found=cardAtOffset(scan,next,at)
        const overlaps=scan.previewCandidates?.some(c=>c!==found && c.start<at+value.length && c.end>begin)
        if (!found || found.start!==at || found.end<at+value.length || overlaps || found.identifier!==id ||
            found.note.modelName!==rule.model || found.note.deckName!==deck.value || portableCardExportRule(found.note)?.problem)
            throw new Error(t('Check card boundaries, the rule and the file deck.', 'Проверьте границы карточки, правило и колоду файла.'))
        current()
        sound.check(value)
        editor.replaceRange(edit.insert,editor.offsetToPos(begin),editor.offsetToPos(end))
        modal.finish()
    }
    save.onclick=()=>{
        if (saving || save.disabled) return
        saving=true
        body.inert=true
        save.disabled=true
        void commit().catch(error=>{if (!signal.aborted)status.setText(uiDiagnostic(error,t))})
            .finally(()=>{saving=false;body.inert=false;save.disabled=false})
    }
    modal.open()
    try {render()}
    catch (error) {modal.finish();throw error}
    return ()=>{if (!signal.aborted)modal.finish()}
}

export function installStudyCreator(plugin:MyPlugin):void {
    const t=uiFor(plugin.settings)
    let close:(()=>void)|undefined
    const launch=(editor:Editor, view:MarkdownView, image?:TFile)=>{
        if (close) return
        try {close=openCreator(plugin,editor,view,()=>{close=undefined},image)}
        catch (error) {new Notice(uiDiagnostic(error,t))}
    }
    plugin.addCommand({id:'anki-create-study-card',name:t('Create or edit card…','Создать или изменить карточку…'),
        editorCallback:(editor,context)=>{
            const view=plugin.app.workspace.getActiveViewOfType(MarkdownView)
            if (view && view.file===context.file && view.editor===editor) launch(editor,view)
        }})
    plugin.registerEvent(plugin.app.workspace.on('file-menu',(menu,file)=>{
        const view=plugin.app.workspace.getActiveViewOfType(MarkdownView)
        if (!view?.file || !('extension' in file) || !imageName.test(file.name) || view.getMode()!=='source') return
        const source=view.file
        const content=view.editor.getValue()
        if (!content.includes(file.name) && !content.includes(encodeURIComponent(file.name))) return
        menu.addItem(item=>item.setIcon('image').setTitle(t('Rudonium · Image masks…', 'Rudonium · Маски на изображении…')).onClick(()=>{
            if (source===view.file && view===plugin.app.workspace.getActiveViewOfType(MarkdownView)) launch(view.editor,view,file as TFile)
        }))
    }))
    plugin.register(()=>close?.())
}
