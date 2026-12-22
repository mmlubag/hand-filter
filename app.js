const $ = id => document.getElementById(id);
const video = $('video'), canvas = $('view'), ctx = canvas.getContext('2d');
const ink = document.createElement('canvas'), pen = ink.getContext('2d');

const actions = {
  right: {
    16: { word: 'I', color: '#ff9bd4' },
    12: { word: 'love', color: '#ffd275' },
    8: { word: 'you', color: '#c4a1ff' },
    20: { effect: 'heart' }
  },
  left: {
    8: { word: 'so', color: '#7cd7ff' },
    12: { word: 'much', color: '#a3aeff' },
    16: { effect: 'draw' },
    20: { effect: 'fireworks' }
  }
};

const tips = [8, 12, 16, 20];
const drawReleaseRatio = .53;
const drawReleaseDelay = 145;
const trackingGrace = 300;
const modelRoot = 'https://storage.googleapis.com/mediapipe-models/';
const packageUrl = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
let hands, faces, stream;
let running = false, starting = false, swapped = true;
let audioUnlocked = false;
let raf = 0, lastVideoTime = -1, lastStamp = 0, lastFaceTime = 0;
let face = null, lastPoint = null, currentStroke = null;
let strokes = [], hearts = [], sparks = [];
let tracked = new Map(), states = new Map();
let width = 960, height = 540;

function unlockAudio() {
  if (audioUnlocked || !('speechSynthesis' in window)) return;
  audioUnlocked = true;
  $('audio').hidden = true;
  // Some browsers require a tap before the first spoken word.
  const warmup = new SpeechSynthesisUtterance('ready');
  warmup.lang = 'en-US';
  warmup.volume = 0;
  window.speechSynthesis.resume();
  window.speechSynthesis.speak(warmup);
}

function speak(word) {
  if (!('speechSynthesis' in window)) return;
  if (!audioUnlocked) {
    if (navigator.userActivation?.hasBeenActive) unlockAudio();
    else {
      $('audio').hidden = false;
      return;
    }
  }
  const voice = new SpeechSynthesisUtterance(word === 'I' ? 'eye' : word);
  voice.lang = 'en-US';
  voice.rate = .95;
  window.speechSynthesis.speak(voice);
}

// Report one new gesture only after a short hold, and wait for release.
function pinch(side, points, now) {
  const s = states.get(side) || { active: null, candidate: null, since: 0, releaseSince: null };
  states.set(side, s);
  s.lastSeen = now;

  const palm = Math.max(12, distance(points[0], points[9]));
  const ratio = f => distance(points[4], points[f]) / palm;

  if (s.active !== null) {
    const drawing = actions[side][s.active]?.effect === 'draw';
    if (drawing) {
      if (ratio(s.active) < drawReleaseRatio) {
        s.releaseSince = null;
        return { finger: s.active, fresh: false };
      }

      // Wait for a real release; a single noisy frame shouldn't lift the pen.
      s.releaseSince ??= now;
      if (now - s.releaseSince < drawReleaseDelay) {
        return { finger: s.active, fresh: false, paused: true };
      }
    } else if (ratio(s.active) < .42) {
      return { finger: s.active, fresh: false };
    }

    s.active = s.candidate = null;
    s.releaseSince = null;
  }

  const nearest = tips.reduce((a, b) => ratio(a) < ratio(b) ? a : b);
  const drawing = actions[side][nearest]?.effect === 'draw';
  if (ratio(nearest) > (drawing ? .32 : .27)) {
    s.candidate = null;
    return {};
  }

  if (s.candidate !== nearest) {
    s.candidate = nearest;
    s.since = now;
  } else if (now - s.since >= (drawing ? 45 : 95)) {
    s.active = nearest;
    return { finger: nearest, fresh: true };
  }
  return {};
}

function distance(a, b) {
  return Math.hypot(a.x-b.x, a.y-b.y);
}

function point(p) {
  return { x: (1-p.x)*width, y: p.y*height };
}

function setSize() {
  const scale = Math.min(1, 960/video.videoWidth);
  width = Math.max(1, Math.round(video.videoWidth*scale));
  height = Math.max(1, Math.round(video.videoHeight*scale));
  canvas.width = ink.width = width;
  canvas.height = ink.height = height;
  strokes = [];
  endStroke();
}

function endStroke() {
  lastPoint = currentStroke = null;
}

function segment(a, b) {
  pen.save();
  pen.lineCap = pen.lineJoin = 'round';
  pen.strokeStyle = '#74d6ff';
  pen.lineWidth = 6;
  pen.shadowBlur = 10;
  pen.shadowColor = '#369dff';
  pen.beginPath();
  pen.moveTo(a.x,a.y);
  pen.lineTo(b.x+.01,b.y);
  pen.stroke();
  pen.restore();
}

function drawAt(p) {
  if (!currentStroke) {
    currentStroke = [p];
    strokes.push(currentStroke);
    segment(p,p);
    lastPoint = p;
    return;
  }

  // Smooth small jitters without making fast hand movements feel delayed.
  const d = distance(p,lastPoint);
  const weight = Math.min(.95,.64+d/80);
  p = {
    x: lastPoint.x+(p.x-lastPoint.x)*weight,
    y: lastPoint.y+(p.y-lastPoint.y)*weight
  };

  if (distance(lastPoint,p) < .65) return;
  currentStroke.push(p);
  segment(lastPoint,p);
  lastPoint = p;
}

function redrawInk() {
  pen.clearRect(0,0,width,height);
  for (const stroke of strokes) {
    if (stroke.length === 1) segment(stroke[0],stroke[0]);
    for (let i=1; i<stroke.length; i++) segment(stroke[i-1],stroke[i]);
  }
}

function fire(source, now) {
  const colors = ['#ff7dc8','#ffcf73','#89dcff','#c8a2ff','#8bffc7','#ffffff'];
  for (let k=0;k<3;k++) {
    const x = Math.max(width*.09,Math.min(width*.91,source.x+(k-1)*width*.12));
    const y = Math.max(height*.09,Math.min(height*.88,source.y-height*(.12+k*.045)));
    const shade = colors[Math.floor(Math.random()*colors.length)];
    for (let i=0;i<50;i++) {
      const a = i*Math.PI*2/50+(Math.random()-.5)*.17;
      const speed = (45+Math.random()*185)*width/960;
      sparks.push({x,y,vx:Math.cos(a)*speed,vy:Math.sin(a)*speed,
        start:now+k*190, life:900+Math.random()*850,
        color: Math.random()>.17 ? shade : '#ffffff'});
    }
  }
}

function heart(source, now) {
  hearts.push({ source, start: now });
}

function emitEffects(now) {
  hearts = hearts.filter(h => now-h.start<2800);
  for (const h of hearts) {
    const t = (now-h.start)/1000;
    const target = face || {x:width*.5,y:height*.22};
    const mix = Math.min(1,t/.43);
    const u = mix*mix*(3-2*mix);
    const x = h.source.x*(1-u)+target.x*u, y = h.source.y*(1-u)+target.y*u;
    const size = width*.115*(.35+.65*u)*(1+.06*Math.sin(t*8));
    ctx.save();
    ctx.globalAlpha = Math.max(0,Math.min(1,(2.8-t)/.5));
    ctx.font = size + 'px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('💙',x,y);
    for (let j=0;j<5;j++) {
      const a = j*Math.PI*2/5+t*1.5;
      const px=x+Math.cos(a)*size*.59, py=y+Math.sin(a)*size*.59;
      ctx.fillStyle='#b6eaff';ctx.font='14px sans-serif';ctx.fillText('✦',px,py);
    }
    ctx.restore();
  }
  sparks = sparks.filter(p => now-p.start<p.life);
  for (const p of sparks) {
    if (now<p.start) continue;
    const t=(now-p.start)/1000, trail=Math.max(0,t-.055);
    const x=p.x+p.vx*t, y=p.y+p.vy*t+58*t*t;
    ctx.save();
    ctx.globalAlpha=Math.max(0,1-(now-p.start)/p.life);
    ctx.strokeStyle=p.color;ctx.shadowColor=p.color;ctx.shadowBlur=6;ctx.lineWidth=2;
    ctx.beginPath();ctx.moveTo(p.x+p.vx*trail,p.y+p.vy*trail+58*trail*trail);ctx.lineTo(x,y);ctx.stroke();
    ctx.fillStyle=p.color;ctx.beginPath();ctx.arc(x,y,2.3,0,Math.PI*2);ctx.fill();
    ctx.restore();
  }
}

function drawLabel(p, word, color, palm, active) {
  const size = Math.max(20,Math.min(43,palm*.32))*(active?1.1:1);
  ctx.save();
  ctx.font = '800 '+ size +'px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.textAlign='center';ctx.textBaseline='bottom';
  ctx.lineJoin='round';ctx.lineWidth=4;ctx.strokeStyle='#0a1020b0';
  const w=ctx.measureText(word).width/2;
  const x=Math.max(w+4,Math.min(width-w-4,p.x)), y=Math.max(size+4,p.y-13);
  ctx.strokeText(word,x,y);ctx.fillStyle=color;ctx.fillText(word,x,y);
  ctx.beginPath();ctx.arc(p.x,p.y,active?5:3,0,Math.PI*2);ctx.fillStyle='#fff5ff';ctx.fill();
  ctx.restore();
}

function processHands(result, now) {
  const seen = new Set(), labels = result.handedness || result.handednesses || [];
  let drawing = false;

  // Keep a held pinch alive through short gaps, but not after a long absence.
  for (const [side,state] of states) {
    if (now-state.lastSeen > trackingGrace) {
      if (actions[side][state.active]?.effect==='draw') endStroke();
      states.delete(side);
      tracked.delete(side);
    }
  }

  for (let i=0;i<result.landmarks.length;i++) {
    const detected = labels[i]?.[0]?.categoryName?.toLowerCase();
    if (!detected || !actions[detected]) continue;
    const side = swapped ? (detected==='left'?'right':'left') : detected;
    if (seen.has(side)) continue;
    seen.add(side);

    const raw = result.landmarks[i].map(point);
    const {finger,fresh,paused} = pinch(side,raw,now);
    const old = tracked.get(side);
    const p = old
      ? raw.map((q,j)=>({x:.65*q.x+.35*old.points[j].x,y:.65*q.y+.35*old.points[j].y}))
      : raw;

    tracked.set(side,{points:p,finger});
    const action = actions[side][finger];

    if (action?.effect==='draw') {
      drawing = true;
      if (!paused) {
        // Use the center of the pinch, not the shaky tip of one finger.
        drawAt({x:(raw[4].x+raw[finger].x)/2,y:(raw[4].y+raw[finger].y)/2});
      }
    }

    if (fresh && action) {
      if (action.word) speak(action.word);
      const source = {x:(p[4].x+p[finger].x)/2,y:(p[4].y+p[finger].y)/2};
      if (action.effect==='heart') heart(source,now);
      if (action.effect==='fireworks') fire(source,now);
    }
  }

  for (const side of tracked.keys()) {
    if (!seen.has(side)) tracked.delete(side);
  }

  const left = states.get('left');
  if (!seen.has('left') && left?.active===16 && now-left.lastSeen<=trackingGrace) {
    drawing = true;
  }
  if (!drawing) endStroke();
}

function render(now) {
  if (!running) return;
  if (video.readyState>=2 && video.videoWidth) {
    if (video.currentTime!==lastVideoTime) {
      lastVideoTime=video.currentTime;
      lastStamp=Math.max(lastStamp+1,now);
      try {
        processHands(hands.detectForVideo(video,lastStamp),now);
        // Face tracking is only needed for the blue heart animation.
        if (!hearts.length) face = null;
        if (faces && hearts.length && now-lastFaceTime>180) {
          lastFaceTime=now;
          try {
            const result=faces.detectForVideo(video,lastStamp);
            const f=result.faceLandmarks?.[0]?.[10];
            face=f ? point(f) : null;
            if (face) face.y=Math.max(height*.08,face.y-10);
          } catch (error) {
            console.warn('Face tracking unavailable:',error);
            faces = null;
            face = null;
          }
        }
      } catch(error) {
        console.error(error);
        stopCamera();
        showPrompt('Tracking stopped. Please try again.', true);
        return;
      }
    }
    ctx.save();ctx.translate(width,0);ctx.scale(-1,1);ctx.drawImage(video,0,0,width,height);ctx.restore();
    ctx.drawImage(ink,0,0);
    emitEffects(now);
    for (const [side,{points:p,finger}] of tracked) {
      const drawing=actions[side][finger]?.effect==='draw';
      if (drawing) {
        ctx.save();ctx.strokeStyle='#b6eaff';ctx.lineWidth=2;ctx.beginPath();ctx.arc(lastPoint?.x ?? (p[4].x+p[finger].x)/2,lastPoint?.y ?? (p[4].y+p[finger].y)/2,7,0,Math.PI*2);ctx.stroke();ctx.restore();
        continue;
      }
      const palm=distance(p[0],p[9]);
      for (const tip of tips) {
        const action=actions[side][tip];
        if (action?.word) drawLabel(p[tip],action.word,action.color,palm,finger===tip);
      }
    }
  }
  raf=requestAnimationFrame(render);
}

async function loadModels() {
  if (hands) return;
  const { FilesetResolver, HandLandmarker, FaceLandmarker } = await import(packageUrl+'/vision_bundle.mjs');
  const vision = await FilesetResolver.forVisionTasks(packageUrl+'/wasm');
  const handOptions = { baseOptions: {modelAssetPath:modelRoot+'hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'},
    runningMode:'VIDEO',numHands:2,minHandDetectionConfidence:.5,minHandPresenceConfidence:.5,minTrackingConfidence:.5 };
  try {
    hands = await HandLandmarker.createFromOptions(vision,{...handOptions,baseOptions:{...handOptions.baseOptions,delegate:'GPU'}});
  } catch(e) {
    hands = await HandLandmarker.createFromOptions(vision,handOptions);
  }
  try {
    faces = await FaceLandmarker.createFromOptions(vision,{baseOptions:{modelAssetPath:modelRoot+'face_landmarker/face_landmarker/float16/1/face_landmarker.task'},runningMode:'VIDEO',numFaces:1});
  } catch(e) {
    console.warn('Face tracking unavailable; heart will use the center of the screen.',e);
  }
}

function showPrompt(message, retry = false) {
  $('prompt').hidden = false;
  $('message').textContent = message;
  $('retry').hidden = !retry;
  $('audio').hidden = true;
}

function stopCamera() {
  running = false;
  cancelAnimationFrame(raf);
  if (stream) stream.getTracks().forEach(track => track.stop());
  stream = null;
  video.srcObject = null;
  tracked.clear();
  states.clear();
  endStroke();
  face = null;
  hearts = [];
  sparks = [];
  lastVideoTime = -1;
  $('audio').hidden = true;
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}

async function startCamera() {
  if (starting || running) return;
  starting = true;
  showPrompt('Allow camera access.');

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Camera access requires HTTPS or localhost.');
    }

    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: {ideal: 960}, height: {ideal: 720}, frameRate: {ideal: 30} },
      audio: false
    });

    video.srcObject = stream;
    await video.play();
    showPrompt('Loading hand tracking…');
    await loadModels();

    setSize();
    running = true;
    $('prompt').hidden = true;

    if ('speechSynthesis' in window) {
      if (navigator.userActivation?.hasBeenActive) unlockAudio();
      else $('audio').hidden = false;
    }

    raf = requestAnimationFrame(render);
  } catch (error) {
    console.error(error);
    stopCamera();
    const message = !navigator.mediaDevices?.getUserMedia
      ? 'Open this page using HTTPS or localhost to access the camera.'
      : error.name === 'NotAllowedError'
        ? 'Allow camera access in your browser settings, then try again.'
        : error.name === 'NotFoundError'
          ? 'No camera found. Connect a camera and try again.'
          : 'Could not start camera or load hand tracking. Check your connection and try again.';
    showPrompt(message, true);
  } finally {
    starting = false;
  }
}

$('retry').addEventListener('click', () => {
  unlockAudio();
  startCamera();
});
$('audio').addEventListener('click', unlockAudio);

document.addEventListener('keydown', event => {
  if (event.repeat) return;
  const key = event.key.toLowerCase();
  if (key === 'c' || key === ' ') {
    event.preventDefault();
    strokes = [];
    endStroke();
    redrawInk();
  } else if (key === 'u') {
    endStroke();
    strokes.pop();
    redrawInk();
  } else if (key === 'x') {
    swapped = !swapped;
    tracked.clear();
    states.clear();
    endStroke();
  }
});

// Double tap the camera view to clear drawings on a phone.
let lastTap = 0;
canvas.addEventListener('pointerup', event => {
  if (!audioUnlocked) unlockAudio();
  if (event.pointerType !== 'touch') return;
  const now = performance.now();
  if (lastTap && now-lastTap < 350) {
    strokes = [];
    endStroke();
    redrawInk();
    lastTap = 0;
  } else {
    lastTap = now;
  }
});

window.addEventListener('pagehide', stopCamera);

startCamera();
