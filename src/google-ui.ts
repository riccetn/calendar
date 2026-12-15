import { button, el, get, icon } from './dom.js'
import { modal, show } from './dialogs.js'
import { add, first, changeMonth, monday, today, format } from './model.js'
import type { View } from './model.js'
import { authorize, displayTime, download, GoogleError, identity, listCalendars, loadIdentity,
  syncWindow, validClientId } from './google.js'
import type { Calendar, Connection, Session, Snapshot } from './google.js'
import { readGoogle, replaceGoogle } from './store.js'

const refreshPeriod=15*60*1000
const when=(ms:number)=>new Date(ms).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
const dayLabel=(d:string)=>format(d,{day:'numeric',month:'short',year:'numeric'})
const message=(error:unknown)=>error instanceof GoogleError ? error.message :
  error instanceof TypeError || error instanceof DOMException ? 'Could not refresh Google. Check your connection and try again.' :
  error instanceof Error ? error.message : 'Google Calendar could not refresh.'

function link(text:string,href:string) {
  const a=el('a','',text)
  a.href=href
  a.target='_blank'
  a.rel='noopener noreferrer'
  return a
}

export async function setupGoogle(db:IDBDatabase, redraw:()=>void) {
  const panel=get('google')
  const notice=get('google-notice')
  const drawer=get<HTMLDialogElement>('drawer')
  const configured=document.querySelector<HTMLMetaElement>('meta[name="google-client-id"]')?.content ?? ''
  const hidden=new Set<string>()
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('calendar-google-v3'):undefined
  let account=await readGoogle(db)
  let session:Session|undefined
  let task:AbortController|undefined
  let warning=''
  let nextAttempt=0
  let lastCheck=0

  function authorized() {
    if (session && session.expires<=Date.now()) session=undefined
    return session
  }

  function paint() {
    panel.replaceChildren()
    if (!account) {
      panel.append(button('Connect Google Calendar','link connect',signIn))
      return
    }
    for (const cal of account.calendars) {
      const row=el('label','source')
      const input=el('input')
      input.type='checkbox'
      input.checked=!hidden.has(cal.id)
      input.setAttribute('aria-label',cal.name+' · Google')
      input.onchange=()=>{
        if (input.checked) hidden.delete(cal.id)
        else hidden.add(cal.id)
        redraw()
      }
      const check=el('span','check')
      check.append(icon('check'))
      const name=el('span','source-text',cal.name)
      name.append(el('span','secondary','Google · Read only'))
      row.append(input,check,name,icon('lock'))
      panel.append(row)
    }
    const last=Math.min(...account.calendars.map(c=>c.synced))
    const cached=last?'Last sync '+when(last):'Sync incomplete'
    const status=el('div','sync-status secondary',task?'Syncing…':cached)
    if (!task && !authorized()) status.append(el('div','','Sign in to refresh'))
    if (warning) status.append(el('div','error',warning))
    const refresh=button(authorized()?'Sync now':'Reconnect Google','link',()=>{
      if (authorized()) void refreshSaved()
      else signIn()
    })
    refresh.disabled=!!task
    const manage=button('Manage','link',settings)
    const buttons=el('div','google-actions')
    buttons.append(refresh,manage)
    panel.append(status,buttons)
  }

  async function reload() {
    const current=await readGoogle(db)
    if (current?.revision===account?.revision) return
    task?.abort()
    task=undefined
    if (current?.subject!==account?.subject || current?.clientId!==account?.clientId) {
      session=undefined
      hidden.clear()
    }
    account=current
    warning=''
    paint()
    redraw()
  }

  async function disconnect() {
    if (!confirm('Remove Google calendars and their cached events from this browser? Personal events and Google originals will stay unchanged.')) return
    task?.abort()
    task=undefined
    session=undefined
    try {
      await replaceGoogle(db,account)
      account=undefined
      hidden.clear()
      warning=''
      nextAttempt=0
      modal.close()
      channel?.postMessage('changed')
      paint()
      redraw()
    } catch {
      modal.append(el('p','error','Could not remove the cache. Reload and retry.'))
    }
  }

  function settings() {
    if (!account) return
    drawer.close()
    show('Google Calendar')
    modal.append(el('p','secondary','Visible calendars can be hidden in the sidebar. Stop syncing a calendar to remove its saved events.'))
    for (const cal of account.calendars) {
      const row=el('div','sync-row')
      row.append(el('strong','',cal.name))
      if (cal.synced) row.append(el('div','secondary','Synced '+when(cal.synced)+' · '+dayLabel(cal.window.first)+' – '+dayLabel(add(cal.window.until,-1))))
      if (cal.error) row.append(el('div','error',cal.error))
      modal.append(row)
    }
    const choose=button(authorized()?'Choose calendars':'Reconnect Google','link',()=>{
      const active=authorized()
      if (active && account) void picker(active,account.clientId,account.subject)
      else signIn()
    })
    choose.disabled=!!task
    modal.append(choose,button('Disconnect Google','danger',()=>void disconnect()),
      el('p','secondary','Disconnect clears local copies. To revoke access at Google, visit '),
      link('Google Account connections','https://myaccount.google.com/connections'))
  }

  function signIn() {
    drawer.close()
    show('Connect Google Calendar')
    modal.append(el('p','','Choose calendars to display alongside Personal. Google events are read only.'),
      el('p','secondary','This browser will keep copies from 30 days ago through 90 days ahead. They stay visible after sign-out until you disconnect.'))
    const saved=account?.clientId || configured
    const input=el('input')
    input.value=saved
    input.autocomplete='off'
    input.placeholder='…apps.googleusercontent.com'
    input.spellcheck=false
    const field=el('label','field','Google OAuth web client ID')
    field.append(input)
    const help=el('details','google-help')
    help.open=!saved
    help.append(el('summary','','Google Cloud setup'),
      el('p','','Enable the Google Calendar API and create a Web application OAuth client. Add this authorized JavaScript origin in Google Cloud.'),
      el('code','',location.origin),el('p','','Enter only the public client ID. Never enter a client secret.'),
      link('Setup instructions','https://github.com/riccetn/calendar#google-calendar'),field)
    const error=el('p','error')
    error.setAttribute('role','alert')
    const connect=button('Loading Google…','primary solid',()=>{})
    connect.disabled=true
    modal.append(help,error,connect)
    loadIdentity().then(auth=>{
      connect.textContent='Continue with Google'
      connect.disabled=false
      connect.onclick=async()=>{
        const id=input.value.trim()
        if (!validClientId(id)) {
          help.open=true
          input.focus()
          error.textContent='Enter the web client ID ending in .apps.googleusercontent.com.'
          return
        }
        error.textContent=''
        connect.disabled=true
        try {
          const active=await authorize(auth,id)
          if (modal.open && connect.isConnected) await picker(active,id)
        } catch (e) {
          error.textContent=message(e)
          connect.disabled=false
        }
      }
    }).catch(e=>{
      error.textContent=message(e)
      connect.textContent='Retry'
      connect.disabled=false
      connect.onclick=signIn
    })
  }

  async function picker(active:Session, clientId:string, knownSubject?:string) {
    const before=account?.revision
    show('Choose calendars')
    const progress=el('p','secondary','Loading your calendars…')
    modal.append(progress)
    const controller=new AbortController()
    const {signal}=controller
    modal.addEventListener('close',()=>controller.abort(),{once:true,signal})
    try {
      const subject=knownSubject ?? await identity(active,signal)
      if (account && subject!==account.subject) throw Error('This is a different Google account. Reconnect the original account or disconnect it first.')
      const available=await listCalendars(active,signal)
      if (signal.aborted || !progress.isConnected) return
      progress.textContent='Select calendars to sync. Deselecting a calendar removes its copies from this device.'
      if (!available.length) throw Error('This account has no readable calendars.')
      const selected=new Set(account?.calendars.map(c=>c.id))
      const list=el('div','google-picker')
      const apply=button('Sync selected','primary solid',()=>{
        const chosen=available.filter(c=>selected.has(c.id))
        if (!chosen.length) return
        if (account?.revision!==before) {
          progress.textContent='Calendar selection changed in another tab. Close this dialog and try again.'
          return
        }
        modal.close()
        session=active
        void sync(clientId,subject,chosen)
      })
      const update=()=>{apply.disabled=!available.some(c=>selected.has(c.id))}
      for (const cal of available) {
        const label=el('label','all-check',cal.name)
        const box=el('input')
        box.type='checkbox'
        box.checked=selected.has(cal.id)
        box.onchange=()=>{
          if (box.checked) selected.add(cal.id)
          else selected.delete(cal.id)
          update()
        }
        label.prepend(box)
        list.append(label)
      }
      update()
      modal.append(list,apply)
    } catch(e) {
      if (!signal.aborted && progress.isConnected) {
        progress.className='error'
        progress.textContent=message(e)
        modal.append(button('Try again','link',signIn))
      }
    } finally {controller.abort()}
  }

  function noteFailure(e:unknown) {
    if (e instanceof GoogleError) {
      if (e.status===401) session=undefined
      nextAttempt=Math.max(nextAttempt,e.retryAt)
    }
    warning=message(e)
  }

  async function sync(clientId:string,subject:string,chosen:Calendar[],checkAccess=false) {
    const active=authorized()
    if (!active || task) return
    if (Date.now()<nextAttempt) {
      warning='Google’s request limit was reached. Try again after '+when(nextAttempt)+'.'
      paint()
      return
    }
    const previous=account
    const controller=new AbortController()
    task=controller
    const {signal}=controller
    const window=syncWindow()
    warning=''
    lastCheck=Date.now()
    paint()
    if (!account) panel.replaceChildren(el('p','secondary','Syncing Google calendars…'))
    try {
      if (checkAccess) {
        const available=await listCalendars(active,signal)
        chosen=available.filter(c=>chosen.some(old=>old.id===c.id))
        if (chosen.length!==previous?.calendars.length) warning='A calendar is no longer available. Its local copy was removed.'
      }
      const calendars:Snapshot[]=[]
      for (const cal of chosen) {
        const prior=previous?.calendars.find(c=>c.id===cal.id)
        try {
          signal.throwIfAborted()
          if (!authorized() || nextAttempt>Date.now()) throw Error(warning || 'Reconnect to sync.')
          calendars.push(await download(cal,window,active,signal))
        } catch(e) {
          signal.throwIfAborted()
          noteFailure(e)
          const cached=prior ?? {...cal,events:[],synced:0,window}
          calendars.push({...cached,error:message(e)})
        }
      }
      signal.throwIfAborted()
      const next=calendars.length?{clientId,subject,calendars,revision:crypto.randomUUID()}:undefined
      await replaceGoogle(db,previous,next)
      if (signal.aborted) return
      account=next
      if (!account) session=undefined
      channel?.postMessage('changed')
    } catch(e) {
      if (signal.aborted) return
      noteFailure(e)
      await reload()
    } finally {
      if (task===controller) {
        task=undefined
        paint()
        redraw()
      }
    }
  }

  async function refreshSaved() {
    if (account) await sync(account.clientId,account.subject,account.calendars,true)
  }

  function tick() {
    if (!account || document.hidden || task) return
    if (!authorized()) {
      paint()
      return
    }
    if (navigator.onLine && Date.now()>=nextAttempt && Date.now()-lastCheck>=refreshPeriod && !modal.open) void refreshSaved()
  }

  if (channel) channel.onmessage=()=>void reload()
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden) void reload().then(tick)
  })
  window.addEventListener('online',tick)
  setInterval(tick,60000)
  paint()

  return (key:string,view:View)=>{
    const start=view==='month'?monday(first(key)):view==='week'?monday(key):key
    const end=view==='month'?add(monday(add(first(changeMonth(key,1)),-1)),7):add(start,7)
    const shown=account?.calendars.filter(cal=>!hidden.has(cal.id)) ?? []
    const outside=shown.some(cal=>start<cal.window.first || end>cal.window.until)
    const incomplete=shown.some(cal=>cal.error)
    notice.textContent=warning || (incomplete?'Google Calendar refresh incomplete. Check Manage for details.':
      outside?'Some dates are outside the Google Calendar sync range.':'')
    notice.hidden=!notice.textContent
    return shown.flatMap(cal=>cal.events.map(displayTime))
  }
}
