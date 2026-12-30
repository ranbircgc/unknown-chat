import { useEffect, useRef, useState } from 'react';
import { Sun, Moon, ArrowRight, ArrowUpRight, ShieldCheck, Sparkles, MessageCircle, UserRound, LockKeyhole, Globe2, Heart, Zap, X, Flag, Ban, Send, ChevronLeft, Check, Shuffle, SlidersHorizontal, Mic, Square, Image, Search } from 'lucide-react';

type Screen = 'home' | 'setup' | 'chat';
type Mode = 'random' | 'interests';
type Connection = 'idle' | 'connecting' | 'waiting' | 'connected' | 'error';
type ChatMessage = { id?: string; from: 'me' | 'them'; text: string; time: string; kind?: 'text' | 'gif' | 'voice'; mediaUrl?: string; durationMs?: number; pending?: boolean; failed?: boolean; unconfirmed?: boolean; loaded?: boolean };
type ServerEvent = { type?: string; message?: string; text?: string; sentAt?: number; reason?: string; roomId?: string; protocol?: number; clientId?: string; mimeType?: string; durationMs?: number; size?: number; url?: string; alt?: string };
type Gif = { id: string; title: string; url: string; preview: string };
type Voice = { blob: Blob; socket: WebSocket; room: string | null; clientId: string; durationMs: number; mimeType: string; audioUrl?: string; sent?: boolean };

const interests = ['Technology', 'AI & ML', 'Gaming', 'Music', 'Movies', 'Anime', 'Travel', 'Food', 'Fitness', 'Books', 'Philosophy', 'Startups', 'Memes', 'Deep talks', 'Just bored'];
const validGif = (raw: unknown): string | null => {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  try {
    const url=new URL(raw);
    if(url.protocol !== 'https:' || !/^media[0-4]?\.giphy\.com$/.test(url.hostname) || url.username || url.password || url.port ||
      !/^\/media\/(?:[A-Za-z0-9._=-]+\/)*[A-Za-z0-9_-]+\.gif$/.test(url.pathname)) return null;
    url.search=''; url.hash=''; return url.href;
  } catch { return null; }
};

function App() {
  const [screen, setScreen] = useState<Screen>('home');
  const [mode, setMode] = useState<Mode>('random');
  const [selected, setSelected] = useState<string[]>([]);
  const [language, setLanguage] = useState('Any language');
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [connectionState, setConnectionState] = useState<Connection>('idle');
  const [nickname, setNickname] = useState('Unknown');
  const socketRef = useRef<WebSocket | null>(null);
  const roomRef = useRef<string | null>(null);
  const protocolRef = useRef(1);
  const generationRef = useRef(0);
  const sessionAbort = useRef<AbortController | null>(null);
  const gifAbort = useRef<AbortController | null>(null);
  const mediaUrls = useRef(new Set<string>());
  const pendingVoiceRef = useRef<{ room: string | null; mimeType: string; durationMs: number; size?: number } | null>(null);
  const outgoingVoiceRef = useRef<Voice | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const recordingEpoch = useRef(0);
  const recordingTimer = useRef<number | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [voicePending, setVoicePending] = useState(false);
  const [showGifPicker, setShowGifPicker] = useState(false);
  const [gifQuery, setGifQuery] = useState('');
  const [gifResults, setGifResults] = useState<Gif[]>([]);
  const [gifLoading, setGifLoading] = useState(false);
  const [gifError, setGifError] = useState('');
  const [draft, setDraft] = useState('');
  const [modal, setModal] = useState<'report' | 'block' | null>(null);
  const [modalPending, setModalPending] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const messageArea = useRef<HTMLDivElement | null>(null);
  const [reportReason, setReportReason] = useState('Harassment or bullying');
  const [notice, setNotice] = useState('');
  const [chatStatus, setChatStatus] = useState('Waiting for an anonymous guest. Do not share identifying information.');
  const [pendingSection, setPendingSection] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try { return localStorage.getItem('unknown-theme') === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
  });
  useEffect(() => { try { localStorage.setItem('unknown-theme', theme); } catch {} }, [theme]);
  useEffect(() => {
    if (screen === 'home' && pendingSection) {
      document.getElementById(pendingSection)?.scrollIntoView({ behavior: 'auto', block: 'start' });
      setPendingSection(null);
    }
  }, [screen, pendingSection]);
  useEffect(() => {
    const dialog=dialogRef.current;
    if(modal && dialog && !dialog.open) dialog.showModal();
    return () => {if(dialog?.open) dialog.close()};
  },[modal]);
  useEffect(() => {
    if(messageArea.current) messageArea.current.scrollTop=messageArea.current.scrollHeight;
  },[messages.length]);

  const revokeMedia = () => { for(const url of mediaUrls.current) URL.revokeObjectURL(url); mediaUrls.current.clear(); };
  const makeMediaUrl = (blob: Blob) => {const url=URL.createObjectURL(blob);mediaUrls.current.add(url);return url;};
  const append = (m: ChatMessage) => setMessages(current => {
    const next=[...current,m];
    if(next.length>250) {
      for(const removed of next.splice(0,next.length-250)) if(removed.kind==='voice' && removed.mediaUrl) {
        URL.revokeObjectURL(removed.mediaUrl);mediaUrls.current.delete(removed.mediaUrl);
      }
    }
    return next;
  });
  const stopRecording = () => {
    recordingEpoch.current++;
    if(recordingTimer.current!==null) window.clearTimeout(recordingTimer.current);
    recordingTimer.current=null;
    const recorder=recorderRef.current;
    recorderRef.current=null;
    if(recorder && recorder.state!=='inactive') {recorder.onstop=null;recorder.ondataavailable=null;try{recorder.stop()}catch{}}
    recordingStreamRef.current?.getTracks().forEach(track=>track.stop());
    recordingStreamRef.current=null;
    setIsRecording(false);
    setVoicePending(false);
    outgoingVoiceRef.current=null;
    pendingVoiceRef.current=null;
  };
  const clearRoom = () => {
    stopRecording(); revokeMedia(); gifAbort.current?.abort(); gifAbort.current=null;
    setMessages([]);setDraft('');setModal(null);setModalPending(false);
    setShowGifPicker(false);setGifResults([]);setGifError('');setGifLoading(false);
    roomRef.current=null;
  };
  const disconnect = () => {
    generationRef.current++;
    sessionAbort.current?.abort();sessionAbort.current=null;
    const old=socketRef.current;socketRef.current=null;
    if(old){old.onopen=null;old.onmessage=null;old.onerror=null;old.onclose=null;try{old.close()}catch{}}
    clearRoom();setConnectionState('idle');
  };
  useEffect(() => () => {
    // StrictMode may mount/unmount this effect; no React state updates on cleanup.
    generationRef.current++;recordingEpoch.current++;
    sessionAbort.current?.abort();gifAbort.current?.abort();
    const ws=socketRef.current;socketRef.current=null;try{ws?.close()}catch{}
    const recorder=recorderRef.current;if(recorder?.state==='recording'){recorder.onstop=null;try{recorder.stop()}catch{}}
    recordingStreamRef.current?.getTracks().forEach(track=>track.stop());
    if(recordingTimer.current!==null) window.clearTimeout(recordingTimer.current);
    revokeMedia();
  },[]);
  const goHome=()=>{disconnect();setScreen('home');setNotice('');window.scrollTo(0,0)};
  const navigateSection = (section: string) => {
    if (screen === 'home') document.getElementById(section)?.scrollIntoView({ behavior: 'auto', block: 'start' });
    else { disconnect();setNotice('');setPendingSection(section);setScreen('home'); }
  };
  const startSetup = (nextMode: Mode) => { disconnect();setNotice('');setMode(nextMode);setScreen('setup');window.scrollTo(0,0); };
  const toggleInterest = (item: string) => setSelected(current => current.includes(item) ? current.filter(x => x !== item) : current.length < 5 ? [...current, item] : current);
  const time=(sentAt?:number)=>sentAt&&Number.isFinite(sentAt)?new Date(sentAt).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'Now';
  const connectSocket = (activeMode: Mode) => {
    const old=socketRef.current;
    if(old){old.onopen=null;old.onmessage=null;old.onerror=null;old.onclose=null;old.close();}
    clearRoom();
    const generation=++generationRef.current;
    protocolRef.current=1;
    setConnectionState('connecting');
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const params = new URLSearchParams({ mode: activeMode, language, interests: activeMode==='interests'?selected.join(','):'' });
    const socket = new WebSocket(`${protocol}//${window.location.host}/api/chat?${params.toString()}`);
    socketRef.current=socket; socket.binaryType='blob';
    const current=()=>socketRef.current===socket && generationRef.current===generation;
    socket.onopen=()=>{if(current()){setConnectionState('waiting');setChatStatus('Looking for a compatible anonymous guest.');}};
    socket.onmessage=event=>{
      if(!current()) return;
      if(event.data instanceof Blob){
        const pending=pendingVoiceRef.current;pendingVoiceRef.current=null;
        if(!pending || !roomRef.current || pending.room!==roomRef.current || event.data.size<1 || event.data.size>1_500_000 || (pending.size&&pending.size!==event.data.size))return;
        const blob=new Blob([event.data],{type:pending.mimeType});
        append({from:'them',text:'Voice note',kind:'voice',mediaUrl:makeMediaUrl(blob),durationMs:pending.durationMs,time:'Now'});
        return;
      }
      let data:ServerEvent;
      try{data=JSON.parse(String(event.data)) as ServerEvent;}catch{return;}
      if(!data||typeof data!=='object')return;
      if(data.protocol===2)protocolRef.current=2;
      if(data.type==='match.found'){
        clearRoom();roomRef.current=typeof data.roomId==='string'?data.roomId:'legacy-room';
        setConnectionState('connected');setChatStatus(protocolRef.current===2?'You are connected. Be respectful and protect your privacy.':'Connected via the legacy chat service. Text delivery cannot be confirmed; GIF search is unavailable. Protect your privacy.');setNotice('');return;
      }
      if(data.roomId && data.roomId!==roomRef.current && data.type!=='queue.waiting')return;
      if(data.type==='queue.waiting'){clearRoom();setConnectionState('waiting');setChatStatus('Looking for a compatible anonymous guest.');setNotice('');}
      else if(data.type==='room.closed'){clearRoom();setConnectionState('waiting');setChatStatus((data.reason||'Conversation ended.')+' Finding your next stranger.');setNotice('');}
      else if(data.type==='block.saved'){
        // Legacy Worker sends queue/match before the block acknowledgement.
        // Preserve that newly announced room; protocol 2 explicitly closes the old room first.
        if(protocolRef.current===2){clearRoom();setConnectionState('waiting');setChatStatus('Guest blocked. Looking for someone else.');}
        setModal(null);setModalPending(false);setNotice(data.message||'Guest blocked.');
      }
      else if(data.type==='report.received'){setModal(null);setModalPending(false);setNotice(data.message||'Report recorded. Review is not guaranteed.');}
      else if(data.type==='session.replaced'||data.type==='session.expired'){
        clearRoom();setConnectionState('error');setNotice(data.message||'Guest session ended. Start again to continue.');
      }
      else if(data.type==='message.new' && roomRef.current && typeof data.text==='string'){
        append({from:'them',text:data.text.slice(0,2000),time:time(data.sentAt)});
      }
      else if(data.type==='gif.new' && roomRef.current){
        const url=validGif(data.url);if(url)append({from:'them',text:String(data.alt||'GIF').slice(0,120),kind:'gif',mediaUrl:url,loaded:false,time:time(data.sentAt)});
      }
      else if(data.type==='message.sent'||data.type==='gif.sent'){
        if(data.clientId)setMessages(current=>current.map(m=>m.id===data.clientId?{...m,pending:false}:m));
      }
      else if(data.type==='voice.new'&&roomRef.current&&['audio/webm;codecs=opus','audio/webm','audio/mp4'].includes(data.mimeType||'')){
        pendingVoiceRef.current={room:roomRef.current,mimeType:data.mimeType!,durationMs:Math.min(30000,Math.max(0,Number(data.durationMs)||0)),size:data.size};
      }
      else if(data.type==='voice.ready'){
        const outgoing=outgoingVoiceRef.current;
        if(!outgoing||outgoing.socket!==socket||outgoing.room!==roomRef.current||outgoing.sent||socket.readyState!==WebSocket.OPEN)return;
        outgoing.sent=true;
        void outgoing.blob.arrayBuffer().then(buffer=>{
          if(!current()||outgoing.room!==roomRef.current||outgoingVoiceRef.current!==outgoing||socket.readyState!==WebSocket.OPEN)return;
          socket.send(buffer);
        }).catch(()=>{if(current()){outgoingVoiceRef.current=null;setVoicePending(false);setNotice('Could not prepare voice note. Please try again.');}});
      }
      else if(data.type==='voice.sent'){
        const outgoing=outgoingVoiceRef.current;
        if(!outgoing||outgoing.socket!==socket||outgoing.room!==roomRef.current)return;
        outgoingVoiceRef.current=null;setVoicePending(false);
        append({from:'me',text:'Voice note',kind:'voice',mediaUrl:makeMediaUrl(outgoing.blob),durationMs:outgoing.durationMs,time:time(data.sentAt)});
      }
      else if(data.type==='error'){
        setModalPending(false);if(roomRef.current)setConnectionState('connected');
        if(data.clientId) setMessages(current=>current.map(m=>m.id===data.clientId?{...m,pending:false,failed:true}:m));
        if(outgoingVoiceRef.current && (!data.clientId || data.clientId===outgoingVoiceRef.current.clientId)){outgoingVoiceRef.current=null;setVoicePending(false);}
        setNotice(data.message||'Something went wrong.');
      }
    };
    socket.onerror=()=>{if(current()){clearRoom();setConnectionState('error');setNotice('Could not connect. Try again.');}};
    socket.onclose=()=>{if(current()){socketRef.current=null;clearRoom();setConnectionState('error');setNotice(previous=>previous||'Connection closed. Try again to reconnect.');}};
  };

  const enterDemo = async () => {
    if (!ageConfirmed) { setNotice('Please confirm that you are 18 or older to continue.'); return; }
    if (mode === 'interests' && selected.length === 0) { setNotice('Choose at least one interest, or switch to random chat.'); return; }
    disconnect();const generation=generationRef.current;
    const controller=new AbortController();sessionAbort.current=controller;
    setScreen('chat');setConnectionState('connecting');setNotice('Checking your temporary guest session.');
    try {
      let response=await fetch('/api/sessions/me',{credentials:'same-origin',signal:controller.signal,cache:'no-store'});
      if(response.status===401)response=await fetch('/api/sessions',{method:'POST',headers:{'content-type':'application/json'},credentials:'same-origin',signal:controller.signal,body:JSON.stringify({ageAttested:true})});
      const payload=await response.json() as {session?:{nickname?:string};error?:string};
      if(!response.ok)throw new Error(payload.error||'Could not create a guest session.');
      if(generation!==generationRef.current||controller.signal.aborted)return;
      setNickname(payload.session?.nickname||'Unknown');
      sessionAbort.current=null;setNotice('');connectSocket(mode);
    }catch(error){
      if(generation!==generationRef.current||controller.signal.aborted)return;
      setConnectionState('error');setNotice(error instanceof Error?error.message:'Guest session unavailable. Try again.');
    }
  };

  const sendEvent=(event:Record<string,unknown>):boolean=>{
    const socket=socketRef.current;
    if(!roomRef.current||socket?.readyState!==WebSocket.OPEN)return false;
    try{socket.send(JSON.stringify({...event,...(protocolRef.current===2?{roomId:roomRef.current}:{})}));return true;}catch{return false;}
  };
  const awaitAck=(id:string,room:string|null)=>{if(protocolRef.current===2)window.setTimeout(()=>{if(roomRef.current===room)setMessages(current=>current.map(m=>m.id===id&&m.pending?{...m,pending:false,failed:true}:m));},10000);};
  const sendMessage=()=>{
    const value=draft.trim();if(!value||value.length>2000)return;
    if(connectionState!=='connected'){setNotice('Wait until a stranger connects.');return;}
    const id=crypto.randomUUID();
    if(!sendEvent({type:'message.send',text:value,clientId:id})){setNotice('Could not send. Try reconnecting.');return;}
    append({id,from:'me',text:value,time:'Now',pending:protocolRef.current===2,unconfirmed:protocolRef.current!==2});awaitAck(id,roomRef.current);setDraft('');
  };
  const sendGif=(gif:Gif)=>{
    const url=validGif(gif.url);if(!url||connectionState!=='connected')return;
    const id=crypto.randomUUID();
    if(!sendEvent({type:'gif.send',url,alt:gif.title,clientId:id}))return;
    append({id,from:'me',text:gif.title||'GIF',kind:'gif',mediaUrl:url,loaded:true,time:'Now',pending:protocolRef.current===2,unconfirmed:protocolRef.current!==2});awaitAck(id,roomRef.current);setShowGifPicker(false);
  };
  const searchGifs=async()=>{
    if(connectionState!=='connected'||!roomRef.current)return;
    if(protocolRef.current!==2){setGifError('GIF search is unavailable until the chat service is updated.');return;}
    const query=gifQuery.trim().slice(0,50);if(!query){setGifError('Enter a word to search for.');return;}
    gifAbort.current?.abort();const controller=new AbortController();gifAbort.current=controller;
    setGifLoading(true);setGifError('');setGifResults([]);
    try{
      const response=await fetch('/api/gifs/search',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query}),credentials:'same-origin',signal:controller.signal});
      const payload=await response.json() as {gifs?:Gif[];error?:string};
      if(!response.ok)throw new Error(payload.error||'GIF search unavailable.');
      if(controller.signal.aborted)return;
      const results=(Array.isArray(payload.gifs)?payload.gifs:[]).flatMap(g=>{const url=validGif(g.url),preview=validGif(g.preview);return url&&preview?[{...g,url,preview}]:[];}).slice(0,12);
      setGifResults(results);if(!results.length)setGifError('No GIFs found. Try another search.');
    }catch(error){if(!controller.signal.aborted)setGifError(error instanceof Error?error.message:'GIF search unavailable.');}
    finally{if(gifAbort.current===controller){gifAbort.current=null;setGifLoading(false);}}
  };
  const toggleVoiceRecording=async()=>{
    if(isRecording){
      if(recordingTimer.current!==null)window.clearTimeout(recordingTimer.current);
      recordingTimer.current=null;if(recorderRef.current?.state==='recording')recorderRef.current.stop();setIsRecording(false);return;
    }
    if(voicePending||connectionState!=='connected'||!roomRef.current||socketRef.current?.readyState!==WebSocket.OPEN){setNotice('Connect with a stranger before recording a voice note.');return;}
    if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'){setNotice('Voice recording requires HTTPS and a supported browser.');return;}
    const epoch=++recordingEpoch.current, socket=socketRef.current, room=roomRef.current;
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(recordingEpoch.current!==epoch||socketRef.current!==socket||roomRef.current!==room){stream.getTracks().forEach(t=>t.stop());return;}
      const mimeType=MediaRecorder.isTypeSupported('audio/webm;codecs=opus')?'audio/webm;codecs=opus':MediaRecorder.isTypeSupported('audio/mp4')?'audio/mp4':'';
      if(!mimeType){stream.getTracks().forEach(t=>t.stop());setNotice('This browser does not support the required audio format.');return;}
      const recorder=new MediaRecorder(stream,{mimeType});recorderRef.current=recorder;recordingStreamRef.current=stream;
      const chunks:BlobPart[]=[];const started=Date.now();let bytes=0;
      recorder.ondataavailable=event=>{if(event.data.size){bytes+=event.data.size;if(bytes<=1_500_000)chunks.push(event.data);else if(recorder.state==='recording')recorder.stop();}};
      recorder.onstop=()=>{
        stream.getTracks().forEach(t=>t.stop());if(recordingStreamRef.current===stream)recordingStreamRef.current=null;
        if(recordingEpoch.current!==epoch||roomRef.current!==room||socketRef.current!==socket||socket.readyState!==WebSocket.OPEN)return;
        recorderRef.current=null;if(recordingTimer.current!==null)window.clearTimeout(recordingTimer.current);recordingTimer.current=null;setIsRecording(false);
        const blob=new Blob(chunks,{type:mimeType}), durationMs=Math.min(30000,Date.now()-started);
        if(bytes>1_500_000||blob.size<1||durationMs<500){setNotice('Voice notes must be at least half a second and under 1.5 MB.');return;}
        const clientId=crypto.randomUUID();
        const voice={blob,socket,room,clientId,durationMs,mimeType};outgoingVoiceRef.current=voice;setVoicePending(true);
        if(!sendEvent({type:'voice.begin',mimeType,durationMs,clientId})){outgoingVoiceRef.current=null;setVoicePending(false);setNotice('Voice note could not be sent.');return;}
        window.setTimeout(()=>{if(outgoingVoiceRef.current===voice){outgoingVoiceRef.current=null;setVoicePending(false);setNotice('Voice note was not accepted. Please try again.');}},12000);
      };
      recorder.start(250);setIsRecording(true);
      recordingTimer.current=window.setTimeout(()=>{if(recorder.state==='recording')recorder.stop();},30000);
    }catch(error){
      if(recordingEpoch.current!==epoch)return;
      recordingStreamRef.current?.getTracks().forEach(t=>t.stop());recordingStreamRef.current=null;setIsRecording(false);
      const name=error instanceof DOMException?error.name:'';
      setNotice(name==='NotAllowedError'||name==='SecurityError'?'Microphone access was denied. Allow it in your browser if you want to send voice notes.':'Could not start microphone recording.');
    }
  };
  const nextDemo=()=>{
    if(connectionState==='error'||connectionState==='idle'){void enterDemo();return;}
    if(connectionState!=='connected')return;
    if(protocolRef.current===2){if(sendEvent({type:'room.next'})){stopRecording();setConnectionState('waiting');setChatStatus('Finding another guest.');}return;}
    if(socketRef.current?.readyState===WebSocket.OPEN)socketRef.current.send(JSON.stringify({type:'room.end'}));
    connectSocket(mode);
  };
  const leaveChat=()=>goHome();
  const submitSafety=()=>{
    if(connectionState!=='connected'||!modal||modalPending||!sendEvent(modal==='report'?{type:'report.submit',reason:reportReason}:{type:'block.add'})){setModal(null);setNotice('There is no active conversation.');return;}
    setModalPending(true);setNotice(modal==='report'?'Submitting report.':'Blocking guest.');
  };
  return (
    <div className={`app-shell ${theme === "light" ? "theme-light" : ""}`} data-theme={theme}>
      <a href="#main-content" className="skip-link">Skip to content</a>
      <header className="topbar">
        <button className="brand" onClick={goHome} aria-label="UNKNOWN home"><img className="brand-logo" src={theme === "light" ? "/unknown-logo-light.svg" : "/unknown-logo.svg"} alt="UNKNOWN" /></button>
        <nav className="nav-links"><a href="#how" onClick={e => { e.preventDefault(); navigateSection('how'); }}>How it works</a><a href="#safety" onClick={e => { e.preventDefault(); navigateSection('safety'); }}>Your safety</a><a href="#about" onClick={e => { e.preventDefault(); navigateSection('about'); }}>About</a></nav>
        <div className="topbar-actions"><button className="theme-toggle" onClick={() => setTheme(current => current === "dark" ? "light" : "dark")} aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"} aria-pressed={theme === "light"} title="Toggle colour theme">{theme === "dark" ? <Sun size={17}/> : <Moon size={17}/>}<span>{theme === "dark" ? "Light mode" : "Dark mode"}</span></button><button className="nav-cta" onClick={() => startSetup('random')}>Start talking <ArrowUpRight size={15}/></button></div>
      </header>

      {screen === 'home' && <main id="main-content" tabIndex={-1}>
        <section className="hero">

          <div className="hero-copy">
            <div className="eyebrow">18+ / TEXT-FIRST / NO PUBLIC PROFILE</div>
            <h1>Anonymous text chat.<br/><span>Meet someone new.</span></h1>
            <p className="hero-sub">Start a one-to-one text conversation without creating a public profile. Choose a random match or find someone with a shared interest.</p>
            <div className="hero-actions">
              <button className="button-primary" onClick={() => startSetup('random')}>Meet a stranger <ArrowRight size={17}/></button>
              <button className="button-secondary" onClick={() => startSetup('interests')}><SlidersHorizontal size={16}/> Match by interests</button>
            </div>
            <div className="hero-foot"><span><LockKeyhole size={13}/> No public profile</span><span><Zap size={13}/> Leave anytime</span><span><ShieldCheck size={13}/> Safety controls</span></div>
          </div>
          <div className="hero-art" aria-label="Illustrative preview of an anonymous text conversation">
            <div className="preview-topline"><span> ILLUSTRATIVE CHAT PREVIEW</span><span>01 / TEXT CHAT</span></div>
            <div className="preview-window">
              <div className="preview-header">
                <div className="preview-person"><span className="preview-avatar"><UserRound size={20}/></span><span><b>Someone new</b><small><i/> Anonymous guest</small></span></div>
                <span className="preview-session">EXAMPLE</span>
              </div>
              <div className="preview-messages">
                <div className="preview-day">A CONVERSATION STARTS HERE</div>
                <div className="preview-message received"><small>Someone new</small><p>Hey, what’s something you’ve been curious about lately?</p></div>
                <div className="preview-message sent"><small>You</small><p>Honestly, how people come up with their best ideas.</p></div>
                <div className="preview-message received"><small>Someone new</small><p>That’s a good question to start with.</p></div>
              </div>
              <div className="preview-compose"><span>Write something kind...</span><span className="preview-send"><ArrowRight size={14}/></span></div>
            </div>
            <div className="preview-foot"><span><LockKeyhole size={13}/> No public profile</span><span><MessageCircle size={13}/> One-to-one conversation</span></div>
          </div>
        </section>

        <section className="trust-strip"><div><strong>01</strong><span>Arrive as you are</span></div><div><strong>02</strong><span>Find a conversation</span></div><div><strong>03</strong><span>Leave whenever you want</span></div></section>

        <section className="section how-section" id="how">
          <div className="section-heading"><div className="eyebrow">SIMPLE BY DESIGN</div><h2>Less profile.<br/><span>More personality.</span></h2><p>Skip the performance of social media. Start with a conversation instead.</p></div>
          <div className="feature-grid">
            <article className="feature-card"><div className="feature-icon violet"><Shuffle size={20}/></div><span className="feature-number">01 / DISCOVER</span><h3>Random or by interest</h3><p>Meet someone unexpected, or find a person who shares what you love.</p></article>
            <article className="feature-card"><div className="feature-icon blue"><MessageCircle size={20}/></div><span className="feature-number">02 / CONNECT</span><h3>Just a conversation</h3><p>Text-first chats that let you focus on the person, not their profile.</p></article>
            <article className="feature-card"><div className="feature-icon green"><ShieldCheck size={20}/></div><span className="feature-number">03 / CONTROL</span><h3>Your boundaries matter</h3><p>Report, block, or move on. You decide when a conversation ends.</p></article>
          </div>
        </section>

        <section className="safety-section" id="safety"><div className="safety-visual"><div className="shield-back"><ShieldCheck size={66}/></div><div className="safety-chip chip-one"><LockKeyhole size={14}/> No public profile</div><div className="safety-chip chip-two"><Heart size={14}/> Respect is required</div></div><div className="safety-copy"><div className="eyebrow">A BETTER KIND OF ANONYMOUS</div><h2>Anonymous doesn't mean <span>anything goes.</span></h2><p>We want UNKNOWN to feel open, not unsafe. Clear community rules and visible safety tools are part of the experience, not an afterthought.</p><ul><li><Check size={16}/> 18+ community policy</li><li><Check size={16}/> Block and report controls</li><li><Check size={16}/> No public profiles or follower counts</li><li><Check size={16}/> Leave a conversation at any time</li></ul><a href="/terms.html" className="text-link">Read the community rules <ArrowUpRight size={15}/></a></div></section>

        <section className="closing-cta" id="about"><div className="eyebrow">START A CONVERSATION</div><h2>Choose a match.<br/><span>Start talking.</span></h2><button className="button-primary" onClick={() => startSetup('random')}>Start a conversation <ArrowRight size={17}/></button><p>18+ self-attestation only. Prototype service, not an emergency or staffed safety service.</p></section>
      </main>}

      {screen === 'setup' && <main className="flow-wrap" id="main-content" tabIndex={-1}>
        <button className="back-link" onClick={goHome}><ChevronLeft size={16}/> Back to home</button>
        <div className="flow-card">
          <div className="eyebrow"><span className="live-dot"/> YOUR NEXT CONVERSATION</div>
          <h1>How would you<br/><span>like to connect?</span></h1>
          <p className="flow-intro">Choose your way in. You can change it anytime.</p>
          <div className="mode-switch">
            <button className={mode === 'random' ? 'mode-option active' : 'mode-option'} aria-pressed={mode === 'random'} onClick={() => setMode('random')}><Shuffle size={18}/><b>Surprise me</b><small>Meet someone at random</small></button>
            <button className={mode === 'interests' ? 'mode-option active' : 'mode-option'} aria-pressed={mode === 'interests'} onClick={() => setMode('interests')}><Sparkles size={18}/><b>Find my people</b><small>Match around shared interests</small></button>
          </div>
          {mode === 'interests' && <div className="interest-picker"><div className="picker-heading"><b>What are you into?</b><small>Pick up to 5 interests</small></div><div className="interest-list">{interests.map(item => <button key={item} className={selected.includes(item) ? 'interest selected' : 'interest'} aria-pressed={selected.includes(item)} disabled={!selected.includes(item) && selected.length >= 5} onClick={() => toggleInterest(item)}>{selected.includes(item) && <Check size={12}/>} {item}</button>)}</div></div>}
          <label className="select-label">Conversation language<select value={language} onChange={e => setLanguage(e.target.value)}><option>Any language</option><option>English</option><option>Hindi</option><option>Hinglish</option></select></label>
          <label className="age-check"><input type="checkbox" checked={ageConfirmed} onChange={e => setAgeConfirmed(e.target.checked)}/><span>I confirm that I am 18 years of age or older.</span></label>
          {notice && <p className="inline-notice" role="alert">{notice}</p>}
          <button className="button-primary full-button" onClick={enterDemo}>Continue <ArrowRight size={17}/></button>
          <p className="fine-print"><LockKeyhole size={12}/> Age confirmation is self-attestation, not age verification.</p>
        </div>
      </main>}

      {screen === 'chat' && <main className="chat-page" id="main-content" tabIndex={-1}>
        <div className="demo-banner" role="status"><span className="demo-pill">{connectionState.toUpperCase()}</span> {connectionState === "waiting" ? "Waiting for another person to join…" : connectionState === "connected" ? "You are connected. Be respectful and protect your privacy." : connectionState === "error" ? "Connection unavailable. Retry or exit." : "Connecting to UNKNOWN chat."}</div>
        <div className="chat-layout">
          <aside className="chat-sidebar"><button className="back-link" onClick={leaveChat}><ChevronLeft size={16}/> Exit chat</button><div className="sidebar-label">YOUR SESSION</div><div className="session-card"><div className="session-avatar"><UserRound size={17}/></div><div><b>You are {nickname}</b><small>Guest session · Temporary</small></div></div><div className="sidebar-label">YOUR PREFERENCES</div><div className="preference-line"><Globe2 size={15}/>{language}</div><div className="preference-line"><Sparkles size={15}/>{mode === 'random' ? 'Random matching' : selected.slice(0, 3).join(', ')}</div><div className="privacy-note"><LockKeyhole size={16}/><span><b>Keep it personal, not identifiable.</b><small>Don't share passwords, addresses, or financial details.</small></span></div></aside>
          <section className="chat-panel"><div className="chat-header"><div className="stranger-avatar"><UserRound size={19}/></div><div className="stranger-info"><b>Someone new</b><small><span className={connectionState === "connected" ? "live-dot connected" : "live-dot"}/> {connectionState === "connected" ? "Connected" : connectionState === "waiting" ? "Finding a stranger" : connectionState === "error" ? "Disconnected" : "Connecting"}</small></div><div className="chat-actions"><button title="Report" aria-label="Report conversation" disabled={connectionState!=='connected'} onClick={() => {setModalPending(false);setModal('report')}}><Flag size={16}/></button><button title="Block" aria-label="Block guest" disabled={connectionState!=='connected'} onClick={() => {setModalPending(false);setModal('block')}}><Ban size={16}/></button><button className="next-button" onClick={nextDemo} disabled={connectionState==='connecting'||connectionState==='waiting'}><Shuffle size={14}/><span>{connectionState==='error'||connectionState==='idle'?'Reconnect':'Next stranger'}</span></button></div></div>
            <div className="message-area" role="log" aria-live="polite" aria-label="Conversation messages" ref={messageArea}><div className="chat-date">A NEW CONVERSATION</div><div className="conversation-hint">{chatStatus}</div>{messages.map((m, i) => <div key={m.id||i} className={m.from === 'me' ? 'message-row mine' : 'message-row'}><div className="message-avatar">{m.from === 'me' ? 'U' : '?'}</div><div className="message-content"><div className="message-meta">{m.from === 'me' ? 'You' : 'Someone new'} <span>{m.failed?'Not sent':m.pending?'Sending':m.unconfirmed?'Unconfirmed':m.time}</span></div><div className={m.failed?'message-bubble failed':'message-bubble'}>{m.kind === 'gif' && m.mediaUrl ? (m.loaded?<img className="chat-gif" src={m.mediaUrl} alt={m.text} loading="lazy" referrerPolicy="no-referrer"/>:<button className="load-gif" onClick={()=>setMessages(current=>current.map((msg,index)=>index===i?{...msg,loaded:true}:msg))}>Load GIF from GIPHY</button>) : m.kind === 'voice' && m.mediaUrl ? <audio className="chat-audio" controls preload="metadata" src={m.mediaUrl}/> : m.text}</div></div></div>)}</div>
            {showGifPicker && <div className="gif-picker"><div className="gif-search-row"><input value={gifQuery} maxLength={50} onChange={e => setGifQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') searchGifs(); }} placeholder="Search GIFs..." aria-label="GIF search"/><button onClick={searchGifs} disabled={gifLoading} aria-label="Search GIFs"><Search size={15}/></button><button onClick={() => {gifAbort.current?.abort();setGifLoading(false);setShowGifPicker(false)}} aria-label="Close GIF picker"><X size={15}/></button></div>{gifError && <p className="gif-error">{gifError}</p>}<div className="gif-results">{gifResults.map(gif => <button key={gif.id} onClick={() => sendGif(gif)}><img src={gif.preview} alt={gif.title} loading="lazy" referrerPolicy="no-referrer"/></button>)}</div><div className="giphy-credit">Powered by GIPHY. Searching contacts GIPHY via our service; loading media contacts its CDN.</div></div>}<div className="composer"><button className="media-tool" disabled={connectionState!=='connected'} onClick={() => { setShowGifPicker(v => !v); setGifError(''); }} aria-label="Choose a GIF" title="Choose a GIF"><Image size={17}/></button><textarea aria-label="Message" disabled={connectionState!=='connected'} value={draft} maxLength={2000} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); sendMessage(); } }} placeholder="Write something kind..." rows={1}/><span>{draft.length}/2000</span><button className="media-tool" disabled={connectionState!=='connected'||voicePending} onClick={toggleVoiceRecording} aria-label={isRecording ? 'Stop recording' : 'Record voice note'} title={isRecording ? 'Stop recording' : 'Record voice note'}>{isRecording ? <Square size={15}/> : <Mic size={17}/>}</button><button onClick={sendMessage} disabled={connectionState!=='connected'||!draft.trim()} aria-label="Send message"><Send size={17}/></button></div><div className="chat-bottom-note"><LockKeyhole size={12}/> Messages and voice notes are not saved by the application. Recipients can copy or record them.</div>
          </section>
        </div>
        {notice && <div className="toast" role="status">{notice}<button aria-label="Dismiss notice" onClick={() => setNotice('')}><X size={14}/></button></div>}
      </main>}

      <footer className="footer"><div className="footer-brand"><img className="brand-logo footer-logo" src={theme === "light" ? "/unknown-logo-light.svg" : "/unknown-logo.svg"} alt="UNKNOWN" /></div><span>Talk freely. Stay unknown.</span><div className="footer-links"><a href="#safety" onClick={e => { e.preventDefault(); navigateSection('safety'); }}>Safety</a><a href="#about" onClick={e => { e.preventDefault(); navigateSection('about'); }}>Guidelines</a><a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a></div><small>© 2026 UNKNOWN. Built for better conversations.</small></footer>

      {modal && <dialog className="modal" ref={dialogRef} aria-labelledby="safety-dialog-title" aria-describedby="safety-dialog-description" onCancel={()=>{setModal(null);setModalPending(false)}}><button className="modal-close" aria-label="Close dialog" onClick={() => setModal(null)}><X size={18}/></button><div className="modal-icon">{modal === 'report' ? <Flag size={21}/> : <Ban size={21}/>}</div><h3 id="safety-dialog-title">{modal === 'report' ? 'Report this conversation' : 'Block this guest?'}</h3><p id="safety-dialog-description">{modal === 'report' ? 'Choose the main reason. We store the report reason and session references, not chat messages. Review is not guaranteed.' : 'This guest session will be blocked from matching with your current guest session again.'}</p>{modal === 'report' ? <label className="select-label">Report reason<select className="report-select" value={reportReason} onChange={e => setReportReason(e.target.value)}><option>Harassment or bullying</option><option>Threats or violence</option><option>Hate speech</option><option>Sexual harassment or exploitation</option><option>Scam or spam</option><option>Sharing private information</option><option>Other</option></select></label> : <div className="block-warning">You can leave without explaining why.</div>}<div className="modal-actions"><button autoFocus className="button-secondary" onClick={()=>setModal(null)}>Cancel</button><button className="button-primary" disabled={modalPending} onClick={submitSafety}>{modalPending?'Working...':modal === 'report' ? 'Submit report' : 'Block & leave'}</button></div></dialog>}
    </div>
  );
}

export default App;
