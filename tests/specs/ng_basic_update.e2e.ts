
import { browser } from '@wdio/globals';

import * as fs from 'node:fs';
import * as path from 'node:path';
import { ok as assert } from 'node:assert';

const test_name = (path.basename(__filename) as string).split('.')[0] 
const test_name_fmt = test_name.split('_').reduce((acc,s) => { return acc + ' ' + s.charAt(0).toUpperCase() + s.slice(1)}) + " Test"

const FgYellow = "\x1b[33m"
const Reset = "\x1b[0m"
const FgRed = "\x1b[31m"

function delay(ms: number) {
    return new Promise( resolve => setTimeout(resolve, ms) );
}

async function syncObsidianAnki() {
    const SyncButton = await $('aria/Rudonium — Sync vault with Anki')
    await expect(SyncButton).toExist()
    const hoverLabels = await browser.execute(() => {
        const ribbon = document.querySelector<HTMLElement>('.rudonium-ribbon-action')!
        return {
            plugin: getComputedStyle(ribbon).getPropertyValue('--no-tooltip').trim(),
            workspace: getComputedStyle(document.body).getPropertyValue('--no-tooltip').trim(),
            nativeTitle: ribbon.hasAttribute('title'),
        }
    })
    await expect(hoverLabels.plugin).toBe('true')
    await expect(hoverLabels.workspace).not.toBe('true')
    await expect(hoverLabels.nativeTitle).toBe(false)
    await $(SyncButton).click()

    let logs: Array<Object> = [];
    do
    {
        logs = logs.concat( await browser.getLogs('browser'));
        console.log(logs);
        await delay(100);
    }
    while (!logs.find( e => (e['message'] as string).includes('All done!') ));

    let warningsLogs = logs.filter( e => { return e['level'] == 'WARNING' });
    let errorLogs = logs.filter( e => { return e['level'] == 'ERROR' || e['level'] == 'SEVERE' });

    if (warningsLogs.length > 0 ) 
    {
        console.warn(`${FgYellow}Warnings: `)
        console.warn(warningsLogs);
        console.warn(Reset)
    }
    if (errorLogs.length > 0 ) 
    {
        console.error(`${FgRed}Errors: `);
        console.error(errorLogs);
        console.error(Reset)
    }

    // await delay(500);
    // console.log(logs);
}

describe(test_name_fmt, () => {
    // before(async () => {
    //     // Clean Worker's Anki and Obs
    //     // ReInit Worker Anki and Obs
    //     // Worker WIll Auto Start ANki and Obs after 10Secs
        
    //     // cp -Rf tests/defaults/test_vault tests/ 
    //     // cp -Rf tests/defaults/test_config tests/

    //     try {
    //         fs.rmSync('tests/test_vault');
    //         if (fs.existsSync('tests/test_vault'))
    //             console.log('The path still exists. Remove Failed');
    //         else
    //             console.log('Remove Success.')

    //         fs.cpSync(`tests/defaults/test_vault`, `tests/test_vault`, { recursive: true, force: true, verbatimSymlinks: true });
    //         if (fs.existsSync('tests/test_vault'))
    //             console.log('Copied default Test_vault.');
    //         else
    //             console.log('Could not copy default Test_vault.')
    //         console.log('success copying default vault !');

    //         fs.cpSync(`tests/defaults/test_vault_suites/${test_name}`, `tests/test_vault/${test_name}`, { recursive: true, force: true, verbatimSymlinks: true });
    //         if (fs.existsSync(`tests/test_vault/${test_name}`))
    //             console.log('Copied default Test_vault_suite.');
    //         else
    //             console.log('Could not copy default Test_vault_suite.')
    //     } catch (err) {
    //         console.error(err)
    //     }


    // })

    it('fits issue commands on one row when possible and wraps them within a narrow window', async () => {
        const css = fs.readFileSync(path.resolve('styles.css'), 'utf8')
        for (const labels of [
            ['Исправить формат', 'Аудит', 'Пропустить'],
            ['Убрать связь с отсутствующей записью', 'Провести аудит', 'Пропустить эту запись'],
            ['Remove the link to the missing note', 'Run Audit', 'Skip this record'],
        ]) {
            for (const width of [1000, 320]) {
                const layout = await browser.execute((stylesheet, viewport, commands) => {
                    // A separate viewport exercises responsive rules without resizing the user's window.
                    const frame = document.createElement('iframe')
                    frame.setAttribute('aria-hidden', 'true')
                    frame.style.cssText = 'position:fixed;left:-10000px;top:0;height:500px;border:0'
                    frame.style.width = viewport + 'px'
                    document.body.append(frame)
                    try {
                        const doc = frame.contentDocument!
                        const style = doc.createElement('style')
                        style.textContent = '.notice-container {position:fixed;right:10px;width:340px}' + stylesheet
                        doc.head.append(style)
                        const container = doc.createElement('div')
                        container.className = 'notice-container rudonium-notice-stack rudonium-wide-notice-stack'
                        doc.body.append(container)
                        container.innerHTML = '<div class="notice rudonium-native-notice rudonium-native-issue">' +
                            '<div class="rudonium-notice-message"><div class="rudonium-issue-notice">' +
                            '<div class="rudonium-issue-header"><i></i><strong>Issue</strong></div>' +
                            '<div class="rudonium-notice-actions"></div></div></div></div>'
                        const row = container.querySelector<HTMLElement>('.rudonium-notice-actions')!
                        for (const [index, label] of commands.entries()) {
                            const button = doc.createElement('button')
                            button.textContent = label
                            if (index === 1) { row.append(button); continue }
                            const group = doc.createElement('div')
                            group.className = 'rudonium-split-skip'
                            const arrow = doc.createElement('button')
                            arrow.textContent = '▾'
                            group.append(button, arrow)
                            row.append(group)
                        }
                        const rows = new Set(Array.from(row.children, el => Math.round(el.getBoundingClientRect().top)))
                        const outside = Array.from(container.querySelectorAll('button'), el => el.getBoundingClientRect())
                            .some(rect => rect.left < 0 || rect.right > viewport || rect.width <= 0)
                        const primary = row.querySelector('button')!
                        const clipped = primary.scrollWidth > primary.clientWidth + 1 || primary.scrollHeight > primary.clientHeight + 1
                        return { rows: rows.size, outside, clipped }
                    } finally { frame.remove() }
                }, css, width, labels)
                assert(!layout.outside, 'all commands stay inside the viewport')
                assert(!layout.clipped, 'the entire primary button label stays visible')
                assert(width === 1000 ? layout.rows === 1 : layout.rows > 1, 'responsive command wrapping')
            }
        }
    })

    it('aligns the settings columns in the ribbon dialog and native settings pane', async () => {
        const css = fs.readFileSync(path.resolve('styles.css'), 'utf8')
        const problems = await browser.execute((stylesheet: string) => {
            const frame = document.createElement('iframe')
            frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1200px;height:900px;border:0'
            document.body.append(frame)
            try {
                const doc = frame.contentDocument!
                const style = doc.createElement('style')
                // Include the row borders and compact first/last rows of the host.
                style.textContent = `
                    * { box-sizing: border-box }
                    html { font-size: 16px }
                    body { font: 14px sans-serif; --input-height: 30px; --background-modifier-border: #ccc }
                    select, button, input[type="text"] { height: var(--input-height) }
                    .modal-content .setting-item:first-child { padding-top: 0 }
                    .modal-content .setting-item:last-child { padding-bottom: 0 }
                    .modal-content .setting-item + .setting-item { border-top: 1px solid }
                ` + stylesheet
                doc.head.append(style)
                const pane = doc.createElement('div')
                pane.className = 'modal-content rudonium-settings-pane'
                doc.body.append(pane)
                const select = '<select><option>Профиль с очень длинным названием в настольной Anki</option></select>'
                const row = (label: string, controls: string, cls = '') => `
                    <div class="setting-item ${cls}">
                        <div class="setting-item-info"><div class="setting-item-name">${label}</div></div>
                        <div class="setting-item-control ${controls.includes('<select') ? 'rudonium-value-control' : ''}">${controls}</div>
                    </div>`
                const home = select + '<button class="clickable-icon">↻</button>'
                pane.innerHTML = `
                    <div class="rudonium-settings-section" data-rudonium-tab="home">
                        ${row('Профиль Anki', home, 'rudonium-home-selection')}
                        ${row('Колода по умолчанию', home, 'rudonium-home-selection')}
                    </div>
                    <div class="rudonium-settings-section" data-rudonium-tab="cards">
                        <div class="rudonium-note-rules">
                            <div class="rudonium-rule-actions"><button>Добавить правило</button></div>
                            <div data-anki-note-type-refresh>${row('Типы записей и поля из Anki', '<button>Обновить типы записей</button>')}</div>
                        </div>
                    </div>
                    <div class="rudonium-settings-section rudonium-mode-panel" data-rudonium-tab="sync">
                        ${row('Автоматический запуск', select)}
                    </div>
                    <div class="rudonium-settings-section" data-rudonium-tab="sync">
                        <details open class="rudonium-settings-group anki-settings-disclosure" data-rudonium-settings-group="sync-scope">
                            <summary>Область синхронизации</summary>
                            <div class="rudonium-settings-group-body">
                                <div data-anki-sync-profile>${row('Профиль папок', select + '<button>Настроить профили</button>')}</div>
                                ${row('Назначение колод', '<button>Настроить назначение колод</button>')}
                            </div>
                        </details>
                    </div>
                    <div class="rudonium-settings-section" data-rudonium-tab="interface">
                        ${row('Язык интерфейса', select)}
                        ${row('Команды в палитре Obsidian', select)}
                        ${row('Уведомления', '', 'setting-item-heading')}
                    </div>
                    <div class="rudonium-mask-editor">
                        <div class="rudonium-mask-work">
                            <button hidden class="rudonium-mask-button">Отмена</button>
                            <div hidden class="rudonium-mask-stage"></div>
                        </div>
                        <div class="rudonium-mask-side"><button class="rudonium-mask-button">Изменить</button></div>
                    </div>
                    <div class="rudonium-rule-editor"><div class="rudonium-marker-body">
                        <div class="rudonium-marker-controls">
                            <label class="rudonium-marker-model">Тип записи Anki${select}</label>
                            <fieldset class="rudonium-marker-formats"><legend>Формат карточки</legend>
                                <label><input type="radio" name="format" checked><span>Таблица</span></label>
                                <label><input type="radio" name="format"><span>Блок текста</span></label>
                            </fieldset>
                            <label>Маркер<input type="text" placeholder="@словарь"></label>
                        </div>
                    </div></div>`
                const issues: string[] = []
                const box = (selector: string) => pane.querySelector(selector)!.getBoundingClientRect()
                for (const native of [true, false]) {
                    for (const section of pane.querySelectorAll('.rudonium-settings-section')) section.classList.toggle('setting-item', native)
                    for (const width of [280, 460, 512, 520, 690, 950, 1060]) {
                        pane.style.width = width + 'px'
                        const right = pane.getBoundingClientRect().right
                        const check = (valid: boolean, what: string) => { if (!valid) issues.push([native, width, what].join(' · ')) }
                        for (const item of pane.querySelectorAll<HTMLElement>('.setting-item')) {
                            const computed = frame.contentWindow!.getComputedStyle(item)
                            check(computed.borderTopWidth === '0px' && computed.borderBottomWidth === '0px', 'separator')
                            check(item.scrollWidth <= item.clientWidth + 1, 'overflow ' + item.className)
                        }
                        for (const selector of ['[data-anki-note-type-refresh] button', '.rudonium-rule-actions button',
                            '.rudonium-mode-panel select', '[data-anki-sync-profile] select', '[data-anki-sync-profile] button',
                            '.rudonium-settings-group-body > .setting-item button', '[data-rudonium-tab="interface"] select']) {
                            check(Math.abs(box(selector).right - right) < 1, 'edge ' + selector)
                        }
                        const heading = box('.setting-item-heading')
                        check(heading.height > 0 && heading.height < 30, 'native section heading without control padding')
                        check(box('.rudonium-mask-work button[hidden]').width === 0 && box('.rudonium-mask-stage').width === 0,
                            'hidden mask tools')
                        check(box('.rudonium-mask-side button').width > 0, 'visible mask tools')
                        const profile = box('.rudonium-home-selection select')
                        const deck = box('.rudonium-home-selection + .rudonium-home-selection select')
                        check(Math.abs(profile.left - deck.left) < 1 && Math.abs(profile.width - deck.width) < 1, 'profile and deck')
                        check(width > 512 ? profile.top < box('.rudonium-home-selection .setting-item-name').bottom
                            : profile.top > box('.rudonium-home-selection .setting-item-name').bottom, 'selector wrap')
                        check(Math.abs(box('.rudonium-mode-panel select').left - box('[data-anki-sync-profile] select').left) < 1,
                            'schedule and scope')
                        const legend = box('.rudonium-marker-formats legend')
                        const model = box('.rudonium-marker-model select')
                        const marker = box('.rudonium-marker-controls input[type="text"]')
                        for (const radio of pane.querySelectorAll('.rudonium-marker-formats input')) {
                            const rect = radio.getBoundingClientRect()
                            check(rect.top >= legend.bottom && rect.right < right, 'radio placement')
                            if (width >= 690) {
                                check(Math.abs(model.top - marker.top) <= 1, 'marker and model')
                                check(Math.abs(rect.top + rect.height / 2 - model.top - model.height / 2) <= 1, 'radio alignment')
                            } else check(legend.top > model.bottom && marker.top > rect.bottom, 'stacked format choices')
                        }
                    }
                }
                return issues
            } finally { frame.remove() }
        }, css)
        assert(!problems.length, problems.join('\n'))
    })

    it('should send All-done message to console post sync', async () => {
        try {
            // fs.rmSync('tests/test_vault');
            // Wait for previous run Obsidian's test files to be saved properly
            while (fs.existsSync('tests/test_vault/unlock'))
            {
                console.log('tests/test_vault still exists. Waiting for it be removed ...');
                await delay(100);
            }

            fs.cpSync(`tests/defaults/test_vault`, `tests/test_vault`, { recursive: true, force: true, verbatimSymlinks: true });
            if (fs.existsSync('tests/test_vault'))
                console.log('Copied default Test_vault.');
            else
                console.log('Could not copy default Test_vault.')
            console.log('success copying default vault !');

            fs.cpSync(`tests/defaults/test_vault_suites/${test_name}`, `tests/test_vault/${test_name}`, { recursive: true, force: true, verbatimSymlinks: true });
            if (fs.existsSync(`tests/test_vault/${test_name}`))
                console.log('Copied default Test_vault_suite.');
            else
                console.log('Could not copy default Test_vault_suite.')

            if (fs.existsSync(`tests/defaults/test_vault_suites/${test_name}/.obsidian`))
                fs.cpSync(`tests/defaults/test_vault_suites/${test_name}/.obsidian`, `tests/test_vault/.obsidian`, { recursive: true, force: true, verbatimSymlinks: true });
          

            // fs.cpSync(`tests/defaults/test_vault_suites/${test_name}`, `tests/test_vault/${test_name}`, { recursive: true, force: true, verbatimSymlinks: true });
            // if (fs.existsSync(`tests/test_vault/${test_name}`))
            //     console.log('Copied default Test_vault_suite.');
            // else
            //     console.log('Could not copy default Test_vault_suite.')
            
            // fs.rmSync('tests/config/.local/share/Anki2');
            // fs.cpSync('tests/defaults/test_config/.local/share/Anki2', `tests/config/.local/share/Anki2`, { recursive: true, force: true, verbatimSymlinks: true });

            await fs.promises.writeFile('tests/test_config/reset_perms', 'meow');


        } catch (error) {
            throw new Error('Preparing the test vault failed', { cause: error });
        }
        // ${test_name}
        // try {
        //     fs.cpSync(`tests/defaults/test_vault_suites/${test_name}`, `tests/test_vault/${test_name}`, { recursive: true, force: true, verbatimSymlinks: true });
        //     console.log('success copying vault !');
        // } catch (err) {
        //     console.error(err)
        // }

        await delay(5000);
        // await browser.debug();
        await browser.execute( () => { var btn = [...document.querySelectorAll('button')].find(btn => btn.textContent.includes('Trust')); if(btn) btn.click(); } );
        
        await delay(5000);
        await browser.execute( () => { return dispatchEvent(new KeyboardEvent('keydown', {'key': 'Escape'})); } );
        
        let folder = await $('.nav-folder-title*=ng_basic_update')
        await expect(folder).toExist();
        await folder.click(); // Should drop down files

        let file = await $('.nav-file-title*=ng_basic_update')
        await expect(file).toExist();
        await file.click(); // Should open file in Editor

        await delay(100);        
        
        await browser.saveScreenshot(`logs/${test_name}/Obsidian PreTest.png`)
        // const SyncButton = await $('aria/Rudonium — Sync vault with Anki')
        // await expect(SyncButton).toExist()
        // await $(SyncButton).click()

        // let logs: Array<Object> = [];
        // do
        // {
        //     logs = logs.concat( await browser.getLogs('browser'));
        //     console.log(logs);
        //     await delay(100);
        // }
        // while (!logs.find( e => (e['message'] as string).includes('All done!') ));

        // let warningsLogs = logs.filter( e => { return e['level'] == 'WARNING' });
        // let errorLogs = logs.filter( e => { return e['level'] == 'ERROR' || e['level'] == 'SEVERE' });

        // if (warningsLogs.length > 0 ) 
        // {
        //     console.warn(`${FgYellow}Warnings: `)
        //     console.warn(warningsLogs);
        //     console.warn(Reset)
        // }
        // if (errorLogs.length > 0 ) 
        // {
        //     console.error(`${FgRed}Errors: `);
        //     console.error(errorLogs);
        //     console.error(Reset)
        // }

        // // await delay(500);
        // console.log(logs);
        // console.log('Synced Obsidian and Anki ... Existing Obisdian');
        await syncObsidianAnki();        
        await browser.saveScreenshot(`logs/${test_name}/Obsidian PostTest.png`)
        
        await delay(1000);
        // await browser.debug(); // You can safely Pause for debugging here, else it may create unintended consequences
        // await browser.execute( () => { return window.open('','_self').close(); } );
    })

    it('should have Anki card IDs in Obsidian note', async () => {
        // const fileDefault = fs.readFileSync( path.join(__dirname,`./../../tests/defaults/test_vault_suites/${test_name}/${test_name}.md`), 'utf-8');
        const filePostTest = fs.readFileSync( path.join(__dirname,`./../../tests/test_vault/${test_name}/${test_name}.md`), 'utf-8');
        
        const ID_REGEXP_STR = /\n?(?:<!--)?(?:ID: (\d+).*?)/g;
        const ID_REGEXP_STR_CARD = /<!-- CARD -->/g;

        let number_of_cards = (filePostTest.match(ID_REGEXP_STR) || []).length;
        let number_of_test_cards = (filePostTest.match(ID_REGEXP_STR_CARD) || []).length;

        console.log(`Number of cards in test file are - ${number_of_cards}, number_of_test_cards - ${number_of_test_cards}`);
        
        assert (number_of_cards == number_of_test_cards);
        // assert( fileDefault.split('\n').length == filePostTest.split('\n').length-number_of_cards ) 
        // await delay(5000); // >3000ms req; the last test of this spec, wait for anki and obsidian to close properly
    })

    it('post update, it should not give any errors', async () => {
        await browser.execute( () => { 
            var span = [...document.querySelectorAll('span')].find(s => s.textContent.includes('EDIT ABOVE THIS LINE FOR TEST')); 
            if(span)
            {
                span.innerText = 'This is updated content meow.'                
            }
        });

        const newline = await $('div*=updated content meow')
        await expect(newline).toExist()

        await browser.execute( () => { return dispatchEvent(new KeyboardEvent('keydown', {'key': 's', ctrlKey: true})); } );

        await syncObsidianAnki();        
        await browser.saveScreenshot(`logs/${test_name}/Obsidian PostTest2.png`)

        // await browser.debug();
        console.log('Synced Obsidian and Anki ... Existing Obisdian');
        await browser.closeWindow();
        
        await delay(3000); // esp for PostTest ss of Anki and wait for obsidian teardown
        
        for (const phase of ['PreTest', 'PostTest']) {
            const screenshot = 'Anki ' + phase + '_' + test_name + '.png';
            try {
                await fs.promises.copyFile(path.join('tests/test_config', screenshot), path.join('logs', test_name, screenshot));
            } catch (error) {
                // A driver can close before its optional Anki screenshot is captured.
                if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
            }
        }

        await fs.promises.writeFile('tests/test_vault/unlock', 'meow');
        await delay(5000); // >3000ms req; the last test of this spec, wait for anki and obsidian to close properly
    })
})

