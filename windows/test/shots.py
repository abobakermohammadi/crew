"""Mac proof only. Uses the installed Playwright and a disposable loopback server."""
import pathlib, subprocess, tempfile
from playwright.sync_api import sync_playwright, expect
root=pathlib.Path(__file__).resolve().parents[2]
out=root/'docs/shots/windows'
out.mkdir(parents=True,exist_ok=True)
shell=pathlib.Path.home()/'Library/Caches/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-mac-arm64/chrome-headless-shell'
with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
    server=subprocess.Popen(['node','--input-type=module','-e',"""
import {serveApp} from './windows/app.mjs'
import {demo} from './web/demo.mjs'
const fake={close(){},async request(method,path,body,timeout,signal){
  const route=path.split('?')[0].slice(4)
  const fixture={'projects/start':{job:'demo-job'},jobs:{state:'done',agentId:'0'},send:{ok:true},state:{...demo.state,approvals:[{id:'test',title:'Truncated command',detail:'echo …',truncated:true,agentId:'0'}]},health:{machines:demo.machines},projects:{projects:demo.projects},
    rooms:{rooms:demo.rooms},harnesses:{harnesses:demo.harnesses},stats:demo.stats,
    chat:{messages:[{role:'agent',text:'<script>alert(1)</script> **Safe** <img src=x onerror=alert(1)>'}]},
    'chat/space':demo.space,changes:{files:demo.changes},tasks:{tasks:demo.tasks},todos:{items:demo.todos}}
  if(path.includes('since='))await new Promise(resolve=>signal.addEventListener('abort',resolve))
  return {type:'application/json',status:200,data:Buffer.from(JSON.stringify({rev:'1',...fixture[route]}))}
}}
const app=await serveApp({dir:process.argv[1],client:fake})
console.log(app.address())
""",tmp],cwd=root,stdout=subprocess.PIPE,text=True)
    try:
        address=server.stdout.readline().strip()
        browser=pw.chromium.launch(executable_path=str(shell),args=['--disable-gpu'])
        page=browser.new_page()
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.on('console',lambda e:errors.append(e.text) if e.type=='error' else None)
        page.set_default_timeout(4000)
        page.goto(address)
        page.locator('.widget').wait_for()
        field=page.locator('textarea')
        field.fill('A synthetic task')
        with page.expect_request('**/v1/projects/start') as start:
            field.press('Enter')
        assert start.value.post_data_json['mode']=='ask'
        assert start.value.post_data_json['id']=='Fieldnotes'
        page.get_by_text('Safe',exact=True).wait_for()
        assert page.locator('.thread script,.thread img').count()==0
        assert 'alert(1)' in page.locator('.md').inner_text()
        assert not page.evaluate('document.cookie')
        assert page.get_by_text('Allow',exact=True).count()==0
        field.fill('A synthetic message')
        with page.expect_request('**/v1/send') as send:
            field.press('Enter')
        assert send.value.post_data_json['agent']=='0'
        expect(field).to_have_value("")
        page.locator('nav').get_by_text('New chat',exact=True).click()
        page.locator('.widget').wait_for()
        page.locator('nav').get_by_text('Offline reading').click()
        page.get_by_text('Safe',exact=True).wait_for()
        assert field.input_value()==''

        for w,h in [(1470,830),(1100,700)]:
            page.set_viewport_size({'width':w,'height':h})
            page.goto(address.split('/open/')[0]+'/?demo')
            def shot(name):
                page.wait_for_timeout(120)
                assert not errors,errors
                page.screenshot(path=out/f'{name}-{w}x{h}.png')
            def nav(text): page.locator('nav').get_by_text(text,exact=False).first.click()
            def tool(text): page.get_by_title(text,exact=True).first.click()
            page.locator('.widget').wait_for()
            shot('start')
            assert page.locator('textarea').evaluate('(n)=>document.activeElement===n')
            page.locator('.folder').nth(1).hover()
            page.get_by_title('New chat here').nth(1).click()
            assert page.get_by_title('Project',exact=True).input_value()=='Atlas'
            page.get_by_title('Project',exact=True).select_option('Fieldnotes')
            page.keyboard.press('Control+=')
            assert page.evaluate('document.documentElement.style.zoom')=='1.05'
            page.keyboard.press('Control+0')
            nav('Offline reading');shot('session')
            tool('Side panel');shot('activity');page.keyboard.press('Escape')
            page.locator('.thumb').click();shot('picture');page.keyboard.press('Escape')
            nav('Share a notebook');shot('request')
            nav('Alfred');shot('alfred')
            tool('Side panel');shot('alfred-panel');page.keyboard.press('Escape')
            nav('Search');shot('search')
            nav('Working now');shot('working-now')
            nav('Rooms');shot('rooms')
            page.get_by_text('New room',exact=True).click();shot('new-room')
            tool('Back')
            page.get_by_text('Make Crew look amazing',exact=True).click();shot('room')
            tool('Board');shot('board')
            nav('All files');shot('files')
            page.get_by_text('README.md').click();shot('file');page.keyboard.press('Escape')
            tool('Health');shot('health')
            page.get_by_text('Windows PC',exact=True).click();shot('health-windows')
            tool('Accounts and limits');shot('accounts')
        browser.close()
    finally:
        server.terminate()
        server.wait()
