import sys, os
from pathlib import Path
from urllib.parse import urlsplit
from fastapi.testclient import TestClient
from app.main import app
from app.core.identity import LOCAL_PRINCIPAL_ID
from tests.notebook_fixtures import session, engine

def test_browser(session):
    sys.path.append(r'D:\ANACONDA\Lib\site-packages')
    from playwright.sync_api import sync_playwright
    client=TestClient(app)
    def post(path, **data):
        r=client.post('/api/v1/'+path,json=data)
        assert r.status_code<300,r.text[:200]
        return r.json()['id']
    a=post('courses',name='数学分析')
    b=post('courses',name='大学物理')
    n=post('notebooks/unbound',title='共享笔记',course_ids=[a,b])
    m=post('notebooks/unbound',title='课堂随记')
    errors=[]
    def respond(route):
        req=route.request
        u=urlsplit(req.url)
        if u.path=='/api/auth/get-session':
            return route.fulfill(json={'user':{'id':LOCAL_PRINCIPAL_ID,'email':'qa@example.invalid','name':'QA','emailVerified':True},'session':{'id':'qa','expiresAt':'2099-01-01T00:00:00Z'}})
        if u.path.startswith('/api/auth/'): return route.fulfill(json={'allowAnonymous':False})
        r=client.request(req.method,u.path+'?'+u.query,content=req.post_data_buffer,headers={'content-type':req.headers.get('content-type','application/json')})
        if r.status_code>=400: print(u.path,r.status_code,r.text[:90],flush=True)
        route.fulfill(status=r.status_code,body=r.content,content_type=r.headers.get('content-type','application/json'))
    with sync_playwright() as pw:
        browser=pw.chromium.launch()
        page=browser.new_page(viewport={'width':1440,'height':900})
        page.set_default_timeout(7000)
        page.route('http://127.0.0.1:5173/api/**',respond)
        page.on('pageerror',lambda err: errors.append(str(err)))
        page.on('dialog',lambda d:d.accept())
        def click(label): page.get_by_text(label,exact=True).last.click()
        def shot(name):
            page.wait_for_timeout(300)
            page.screenshot(path=str(Path(os.environ['TEMP'])/('nb-'+name+'.png')))
        try:
            page.goto('http://127.0.0.1:5173/courses')
            page.locator('.course-overview-card').first.wait_for()
            shot('courses')
            click('全部笔记')
            page.locator('.course-note-card').first.wait_for()
            assert page.get_by_text('共享笔记',exact=True).count()==1
            click('列表')
            shot('notes')
            click('全部课程')
            page.locator('.course-overview-card-main').filter(has_text='大学物理').click()
            click('添加已有笔记')
            page.locator('.course-detail-add-options input').first.check()
            click('添加 1 篇')
            page.locator('.course-note-card').filter(has_text='课堂随记').wait_for()
            click('添加已有笔记')
            shot('detail')
            page.set_viewport_size({'width':390,'height':844})
            shot('mobile')
            click('课件与资料 0')
            click('课程笔记 2')
            page.locator('.course-note-card').filter(has_text='共享笔记').click()
            page.wait_for_url('**/courses/'+b+'/notebooks/'+n)
            page.locator('.ProseMirror').first.wait_for()
            shot('editor')
            assert not errors,errors
        finally:
            print(page.url,page.locator('body').inner_text()[:350],errors)
            browser.close()

