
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
                        container.className = 'notice-container'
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
                        return { rows: rows.size, outside }
                    } finally { frame.remove() }
                }, css, width, labels)
                assert(!layout.outside, 'all commands stay inside the viewport')
                assert(width === 1000 ? layout.rows === 1 : layout.rows > 1, 'responsive command wrapping')
            }
        }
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

