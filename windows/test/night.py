"""The night's points in headless Chrome against a stand-in Mac with example data. One browser, own profile."""
import pathlib, subprocess, sys, json
import tempfile
from playwright.sync_api import sync_playwright, expect
root=pathlib.Path(__file__).resolve().parents[2]
out=root/'docs/night/windows-shots'
shell=pathlib.Path.home()/'Library/Caches/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-mac-arm64/chrome-headless-shell'
SIZES=[(1440,900),(900,600)]

def server(tmp,env=None):
    return subprocess.Popen(['node','windows/test/night-server.mjs',tmp],cwd=root,stdout=subprocess.PIPE,text=True,env=env)

def run(point):
    with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
        proc=server(tmp,{**__import__('os').environ,**({'ASKS':'1'} if point=='3' else {}),**({'LIMIT':'1'} if point=='4' else {}),**({'ALONE':'1'} if point in ('10','12','13') else {})})
        try:
            address=proc.stdout.readline().strip()
            browser=pw.chromium.launch(executable_path=str(shell),args=['--disable-gpu'])
            page=browser.new_page(viewport={'width':1440,'height':900})
            errors=[]
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.on('console',lambda e:errors.append(e.text) if e.type=='error' else None)
            page.set_default_timeout(5000)
            page.goto(address)
            def shot(name):
                for w,h in SIZES:
                    page.set_viewport_size({'width':w,'height':h})
                    page.wait_for_timeout(150)
                    page.screenshot(path=out/f'{name}-{w}x{h}.png')
                page.set_viewport_size({'width':1440,'height':900})
                assert not [e for e in errors if '502' not in e],errors
            def chat():
                if not page.get_by_text('Offline reading').count(): page.locator('nav').get_by_text('Fieldnotes').first.click()
                page.locator('nav').get_by_text('Offline reading').click()
                page.get_by_text('Saved for reading offline').first.wait_for()
            POINTS[point](page,shot,chat)
            assert not [e for e in errors if point!='8' or '502' not in e],errors
            browser.close()
            print('ok',point)
        finally:
            proc.kill()

def one(page,shot,chat):
    chat()
    field=page.locator('textarea.words')
    assert page.locator('.queued').count()==1
    field.fill('/')
    page.locator('.suggest button').first.wait_for()
    shot('1-slash')
    field.press('ArrowDown'); field.press('Escape')
    expect(page.locator('.suggest')).to_be_hidden()
    field.fill('look at @Lib')
    page.locator('.suggest button').first.wait_for()
    shot('1-files')
    field.press('Enter')
    assert field.input_value()=='look at @Sources/Library.swift '
    field.fill('and one more thing')
    with page.expect_request('**/v1/send') as send: field.press('Control+Enter')
    assert send.value.post_data_json['steer'] is True
    expect(field).to_have_value('')
    page.get_by_text('Put into the running answer.').wait_for()
    field.press('ArrowUp')
    assert field.input_value()!=''
    field.fill('')
    page.get_by_text('Change',exact=True).click()
    page.locator('.qedit').fill('Also test on a plane')
    shot('1-queued-change')
    with page.expect_request('**/v1/queue') as q: page.get_by_text('Save',exact=True).click()
    assert q.value.post_data_json['text']=='Also test on a plane'
    field.click()
    field.press('Escape')
    page.get_by_text('Press Esc again to stop.').wait_for()
    shot('1-escape')
    with page.expect_request('**/v1/stop'): field.press('Escape')
    field.fill('kept for later')
    page.wait_for_timeout(900)
    page.reload(); chat()
    expect(page.locator('textarea.words')).to_have_value('kept for later')

def two(page,shot,chat):
    chat()
    page.locator('.msg.you').first.hover()
    shot('2-actions')
    page.locator('.msg.you').get_by_text('Undo',exact=True).click()
    page.get_by_text('Undo from here?').wait_for()
    shot('2-undo')
    page.keyboard.press('Escape')
    page.locator('.msg.you').get_by_text('Edit',exact=True).click()
    assert page.locator('textarea.words').input_value().startswith('Make saved')
    page.keyboard.press('Control+f')
    page.locator('.findbox').fill('stor')
    page.get_by_text('1 of 2').wait_for()
    shot('2-find')
    page.keyboard.press('Escape')
    page.keyboard.press('Control+k')
    page.locator('input.search').fill('older')
    page.get_by_text('In chats').wait_for()
    shot('2-search')
    page.locator('.hitRow').click()
    page.locator('.findbox').wait_for()

def three(page,shot,chat):
    chat()
    page.get_by_text('Where should saved stories live?').wait_for()
    page.keyboard.press('Escape')
    page.locator('textarea.words').evaluate('n=>n.blur()')
    page.keyboard.press('2')
    shot('3-requests')
    page.get_by_text('Show all',exact=True).first.click()
    page.locator('.request.plan').scroll_into_view_if_needed()
    shot('3-plan')
    assert page.locator('.request',has_text='Run a long command').get_by_text('Allow',exact=True).count()==0
    q=page.locator('.request',has_text='Where should')
    with page.expect_request('**/v1/answer') as a: q.get_by_text('Answer',exact=True).click()
    assert a.value.post_data_json['answers']=={'Where should saved stories live?':'In the cloud'}

def four(page,shot,chat):
    chat()
    page.get_by_text('Go on with Team Berlin').wait_for()
    shot('4-limit')
    with page.expect_request('**/v1/chat/limit') as r: page.get_by_text('Go on with Team Berlin').click()
    page.get_by_title('You and settings').click()
    shot('4-corner')
    page.locator('.cornerMenu').get_by_text('Accounts').click()
    page.get_by_text('Team Berlin').last.wait_for()
    shot('4-accounts')
    pages=page.locator('.settingsSplit .pages')
    pages.get_by_text('Profile',exact=True).click()
    page.get_by_placeholder('Your name').fill('Sam')
    page.wait_for_timeout(200)
    shot('4-profile')
    for name in ['Usage','Appearance','Devices','This PC','About']:
        pages.get_by_text(name,exact=True).click()
        page.wait_for_timeout(200)
        shot('4-'+name.lower().replace(' ','-'))
    page.keyboard.press('Escape')
    expect(page.locator('dialog')).to_have_count(0)

def five(page,shot,chat):
    chat()
    col=page.locator('.float')
    col.get_by_text('Limits',exact=True).wait_for()
    page.locator('[data-card=limits]').get_by_text('Team Berlin').wait_for()
    shot('5-cards-normal')
    page.locator('[data-card=space]').get_by_title('Smaller Chat space').click(force=True)
    page.locator('[data-card=limits] .cardName').click()
    assert page.locator('[data-card=space].size-line').count()==1 and page.locator('[data-card=limits].size-big').count()==1
    page.locator('[data-card=mac] .cardName').drag_to(page.locator('[data-card=space]'))
    assert col.locator('.card').first.get_attribute('data-card')=='mac'
    edge=page.locator('.edge').bounding_box()
    page.mouse.move(edge['x']+4,edge['y']+200); page.mouse.down(); page.mouse.move(edge['x']-116,edge['y']+200); page.mouse.up()
    assert col.evaluate('n=>n.style.width')=='420px'
    page.wait_for_timeout(300)
    page.reload(); chat()
    page.locator('.float [data-card=space].size-line').wait_for()
    assert page.locator('.float').evaluate('n=>n.style.width')=='420px'
    shot('5-cards-changed')
    page.goto(page.url.split('?')[0]+'?demo')
    page.locator('nav').get_by_text('Offline reading').click()
    page.locator('.thumb').click()
    page.wait_for_timeout(300)
    for w,h in SIZES:
        page.set_viewport_size({'width':w,'height':h})
        page.wait_for_timeout(100)
        box=page.locator('dialog.photo').bounding_box()
        assert box['width']<=w*2/3+1 and box['height']<=h*2/3+1,box
    page.set_viewport_size({'width':1440,'height':900})
    shot('5-photo')

def six(page,shot,chat):
    chat()
    page.locator('.thread .changes').get_by_text('Commit…').click()
    page.get_by_text('Commit 2 files').wait_for()
    shot('6-commit')
    with page.expect_request('**/v1/chat/commit') as r: page.get_by_text('Commit 2 files').click()
    assert r.value.post_data_json['files']==['Sources/Library.swift','Art/Cover.png']
    page.get_by_text('Committed a1b2c3d').wait_for()
    page.keyboard.press('Escape')
    page.locator('.thread .changes select').select_option('t1')
    page.locator('.thread .changes').get_by_text('Sources/Library.swift').click()
    shot('6-diff')

def seven(page,shot,chat):
    chat()
    page.keyboard.press('Control+,')
    pages=page.locator('.settingsSplit .pages')
    pages.get_by_text('Plugins',exact=True).click()
    page.get_by_text('Acme Books').wait_for()
    shot('7-plugins')
    page.get_by_placeholder('Filter your plugins').press_sequentially('not')
    assert page.get_by_placeholder('Filter your plugins').input_value()=='not'
    page.get_by_placeholder('Filter your plugins').fill('')
    with page.expect_request('**/v1/plugins') as r: page.locator('.plugin',has_text='Figma').get_by_text('Connect',exact=True).click()
    assert r.value.post_data_json=={'action':'connect','id':'figma'}
    pages.get_by_text('Accounts',exact=True).click()
    page.get_by_text('Add an account').wait_for()
    shot('7-accounts')
    pages.get_by_text('Alfred',exact=True).click()
    page.get_by_text('Ship on Fridays only.').wait_for()
    shot('7-alfred')
    pages.get_by_text('Notifications',exact=True).click()
    shot('7-notifications')
    page.keyboard.press('Escape')
    page.locator('.bubble').first.wait_for()
    page.set_input_files if False else None
    with page.expect_file_chooser() as fc: page.get_by_title('Add a file').click()
    fc.value.set_files(str(root/'web/Body.png'))
    page.get_by_text('Notes',exact=True).click()
    page.wait_for_timeout(300)
    page.locator('.noteCanvas').click(position={'x':60,'y':50})
    page.get_by_placeholder('Note 1').fill('This edge is too bright')
    shot('7-notes')
    page.get_by_text('Add to message').click()
    assert page.locator('textarea.words').input_value().endswith('1. This edge is too bright')

def eight(page,shot,chat):
    chat()
    page.locator('nav').get_by_text('New chat',exact=True).click()
    page.route('**/v1/**',lambda r:r.fulfill(status=502,content_type='application/json',body='{"error":"Could not reach the paired Mac."}'))
    page.get_by_text('Can’t reach your Mac').wait_for(timeout=40000)
    shot('8-lost')
    page.unroute('**/v1/**')
    page.get_by_text('Try now').click()
    expect(page.locator('.banner')).to_have_count(0)

def nine(page,shot,chat):
    chat()
    page.locator('nav').get_by_text('All files').first.click()
    page.get_by_text('Clean up finished work').wait_for()
    shot('9-files')
    page.on('dialog',lambda d:d.accept())
    with page.expect_request('**/v1/projects/cleanup') as r: page.get_by_text('Clean up finished work').click()
    page.get_by_text('2 worktrees removed').wait_for()
    shot('9-cleanup')
    page.keyboard.press('Escape')
    page.locator('nav').get_by_text('Rooms').click()
    shot('9-rooms')
    page.get_by_text('New room').first.click()
    shot('9-new-room')

def ten(page,shot,chat):
    page.get_by_text('Found 2 accounts from Orca').wait_for()
    page.get_by_text('Your tools').wait_for()
    page.get_by_text('Install it').wait_for()
    shot('10-welcome')
    page.get_by_text('Start using Crew').click()
    page.locator('.widget').wait_for()
    page.wait_for_timeout(300)
    assert page.locator('body').inner_text().count('Mac')==0, page.locator('body').inner_text()
    shot('10-home')

def eleven(page,shot,chat):
    chat()
    page.locator('nav').get_by_text('Today').click()
    page.get_by_text('Offline saving is done').wait_for()
    shot('11-today')
    with page.expect_request('**/v1/feed/save') as r: page.get_by_text('Save',exact=True).click()
    assert r.value.post_data_json=={'id':'i1','on':True}
    page.get_by_text('Open chat').click()
    page.get_by_title('Chat options').click()
    page.get_by_text('Files it made').click()
    page.get_by_text('summary.md').wait_for()
    page.keyboard.press('Escape')
    page.locator('nav').get_by_text('All files').first.click()
    page.get_by_text('Codex account for this project').wait_for()
    shot('11-account')
    with page.expect_request('**/v1/logins') as r: page.get_by_title('Account').select_option('a-2')
    assert r.value.post_data_json['do']=='default'
    chat()
    with page.expect_file_chooser() as fc: page.get_by_title('Add a file').click()
    fc.value.set_files(str(root/'web/Body.png'))
    page.get_by_text('Notes',exact=True).click()
    page.wait_for_timeout(300)
    page.get_by_role('button',name='Draw').click()
    box=page.locator('.noteCanvas').bounding_box()
    before=page.locator('.noteCanvas').evaluate('c=>c.toDataURL()')
    page.mouse.move(box['x']+20,box['y']+20); page.mouse.down(); page.mouse.move(box['x']+90,box['y']+70,steps=5); page.mouse.up()
    assert page.locator('.noteCanvas').evaluate('c=>c.toDataURL()')!=before
    assert page.locator('.noteList input').count()==0
    shot('11-draw')

def twelve(page,shot,chat):
    page.get_by_text('Start using Crew').click()
    chat()
    page.get_by_text('mcp.acme.example').wait_for()
    shot('12-proposal')
    with page.expect_request('**/v1/plugins') as r: page.locator('.proposal').get_by_text('Connect',exact=True).click()
    assert r.value.post_data_json=={'action':'connect','id':'custom-1'}
    page.keyboard.press('Control+,')
    page.locator('.settingsSplit .pages').get_by_text('Plugins',exact=True).click()
    page.get_by_text('Create this file?').wait_for()
    page.wait_for_timeout(1000)
    page.locator('.pageBody').evaluate('n=>n.scrollTop=n.scrollHeight')
    shot('12-agy')

def thirteen(page,shot,chat):
    page.get_by_text('Start using Crew').click()
    page.keyboard.press('Control+,')
    pages=page.locator('.settingsSplit .pages')
    pages.get_by_text('Devices',exact=True).click()
    page.locator('canvas.qr').wait_for()
    page.wait_for_timeout(800)
    shot('13-phone')
    pages.get_by_text('This PC',exact=True).click()
    page.get_by_text('npm downloads').wait_for()
    page.wait_for_timeout(800)
    shot('13-clean')

POINTS={'13':thirteen,'12':twelve,'11':eleven,'10':ten,'9':nine,'7':seven,'8':eight,'1':one,'2':two,'3':three,'4':four,'5':five,'6':six}
if __name__=='__main__': run(sys.argv[1])
