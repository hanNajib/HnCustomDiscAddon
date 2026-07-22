import { system } from '@minecraft/server';

const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const INST_PACK = ['harp','bass','bell','guitar','flute','chime','xylophone','iron_xylophone','cow_bell','didgeridoo','bit','banjo','pling','snare','hat','basedrum'];
const INST_SOUNDS = {
    harp: 'note.harp', bass: 'note.bass', bell: 'note.bell', guitar: 'note.guitar',
    flute: 'note.flute', chime: 'note.chime', xylophone: 'note.xylophone',
    iron_xylophone: 'note.iron_xylophone', cow_bell: 'note.cow_bell',
    didgeridoo: 'note.didgeridoo', bit: 'note.bit', banjo: 'note.banjo',
    pling: 'note.pling', snare: 'note.snare', hat: 'note.hat', basedrum: 'note.basedrum'
};

// PRE-CALCULATED PITCH (Look-up Table)
// Menghindari Math.pow() ribuan kali saat lagu berjalan
const PITCH_TABLE = Array.from({ length: 25 }, (_, i) => Math.pow(2, (i - 12) / 12));

const activeSongs = new Map();

function decodeHnBit(data) {
    if (!data) return [];
    const events = [];
    let i = 0;
    while (i < data.length) {
        // Safe check: Minimum characters for an event (1 midi, 2 inst/vol, 1 delay)
        if (data.length - i < 4) break;

        const midi = B62.indexOf(data[i++]);
        
        // Decode inst & vol (2 chars)
        const ivChar1 = B62.indexOf(data[i++]);
        const ivChar2 = B62.indexOf(data[i++]);
        if (midi === -1 || ivChar1 === -1 || ivChar2 === -1) break;
        
        const ivVal = (ivChar1 * 62) + ivChar2;
        const iid = ivVal >> 6;
        const vol = Math.max(0, (ivVal & 0x3F) / 61.0);

        // Decode delay
        let delay = 0;
        if (data[i] === "+") {
            if (data.length - i < 3) break; // Needs "+", and 2 chars
            i++; // Lewati tanda "+"
            const dChar1 = B62.indexOf(data[i++]);
            const dChar2 = B62.indexOf(data[i++]);
            if (dChar1 === -1 || dChar2 === -1) break;
            delay = (dChar1 * 62) + dChar2; 
        } else {
            delay = B62.indexOf(data[i++]);
            if (delay === -1) break;
        }

        const sanitizedDelay = Math.max(0, delay);
        const instKey = INST_PACK[iid];
        const instSound = (instKey && INST_SOUNDS[instKey]) || 'note.harp';

        events.push({ 
            midi: Math.max(0, Math.min(24, midi)), 
            inst: instSound, 
            vol: Math.min(1, vol), 
            delay: sanitizedDelay 
        });
    }
    return events;
}

export function getSongDuration(songString) {
    return decodeHnBit(songString).reduce((a, b) => a + b.delay, 0);
}

export function playMusicAt(dimension, location, songString, blockKey) {
    stopMusicAt(blockKey);
    
    // Optimasi: Decode sekali di awal, bukan per tick
    const events = decodeHnBit(songString);
    if (events.length === 0) return 0;

    let duration = 0;
    for (const ev of events) {
        duration += ev.delay;
    }

    let idx = 0;
    const tick = () => {
        if (!activeSongs.has(blockKey)) return;
        
        // Handler Chord: Putar semua not yang delay-nya 0 dalam satu tick
        while (idx < events.length) {
            const ev = events[idx];
            
            if (ev.inst) {
                dimension.playSound(ev.inst, location, { 
                    pitch: PITCH_TABLE[ev.midi] ?? 1, 
                    volume: Math.min(1, ev.vol * 2.5)
                });
            }

            idx++;

            if (ev.delay > 0) {
                const runId = system.runTimeout(tick, ev.delay);
                activeSongs.set(blockKey, { runId });
                return; 
            }
        }
        activeSongs.delete(blockKey);
    };

    activeSongs.set(blockKey, { runId: null });
    tick();

    return duration;
}

export function stopMusicAt(key) {
    const s = activeSongs.get(key);
    if (s?.runId) system.clearRun(s.runId);
    activeSongs.delete(key);
}