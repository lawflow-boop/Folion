"""Compare long Mandarin monologues and speaker changes on fictional speech."""
import array
import random
import json
import os
from pathlib import Path
import subprocess
from datetime import datetime
import tempfile

from check_live_asr import speech, silence, save
from score_hearing import distance, normalized


def make(root):
    phrases = [
        "审判长，关于刚才提到的付款问题，我向法庭作以下说明。",
        "双方在去年三月十五日签订了合同。合同约定分三期付款。",
        "第一笔货款是三十万元，第二笔是十三万元。",
        "我方没有收到最后一笔货款，也没有同意延长付款期限。",
        "请法庭核对银行转账记录，相关凭证已经随证据清单提交。",
    ]
    narration = ("我方在收到这份合同以后就开始安排发货，第一批货物在四月十六日送到仓库，"
                 "第二批货物在五月二十一日由对方安排的司机提走，"
                 "当时没有人在送货单上签字，但是被告在当天晚上通过微信确认收到全部货物，"
                 "双方之后核对过两次账目，至今仍有十三万元没有支付。")
    audio = {}
    def utter(voice, line):
        if (voice, line) not in audio:
            audio[voice,line] = speech(root, 200 + 2*len(audio)+voice, line)
        return audio[voice,line]
    refs = []
    def track(label, parts, gaps):
        pcm = silence(.4)
        for i, (voice, text) in enumerate(parts):
            if i:
                pcm += silence(gaps[i-1])
            pcm += utter(voice, text)
        save(root / f"long{len(refs)}.wav", pcm+silence(1.15))
        refs.append((label, ''.join(s for _,s in parts), [v for v,_ in parts]))
    for voice in [0,1]:
        for i, phrase in enumerate(phrases[:4]):
            save(root / f"probe{voice*4+i}.wav", silence(.16) + utter(voice,phrase) + silence(.62))
        track(f"连续独白{voice+1}", [(voice,narration)], [])
        track(f"自然停顿{voice+1}", [(voice,p) for p in phrases],[.47,.66,.83,.54])
    track("交替问答", [(0,"请被告明确收到的货款金额。"),(1,phrases[2]),
                   (0,"请被告说明，最后一笔货款是否已经支付？"),(1,phrases[3])],[.54,.72,.56])
    # The first two utterances have no trusted speaker yet. Keep the same
    # initial speech and change only the quiet reply after a 300 ms gap.
    line = "请先听我把事情经过讲完整，当时收到的合同和之前确认的版本有些地方不太一样。"
    for voice in [0, 1]:
        x = utter(voice, line)
        save(root / f"start{voice}.wav", silence(.16) + x + silence(.55))
        for change in [0, 1]:
            rng = random.Random(123 + voice)
            ending = utter(voice ^ change, line)[-16000:]
            weak = array.array("h", (int(n * .035) for n in ending))
            pcm = silence(.16) + x[:-16000] + silence(.30) + weak + silence(.44)
            noisy = array.array("h", (max(-32768,min(32767,round(n+rng.gauss(0,46)))) for n in pcm))
            save(root / f"end{voice}-{change}.wav", noisy)
    return refs


def main():
    base = Path(__file__).resolve().parents[1]
    runtime = Path(os.environ.get('FOLION_LIVE_BUNDLE_DIR', base/'src-tauri/resources/asr')).resolve()
    models = Path.home()/'Library/Application Support/Folion Beta/models/asr'
    scratch = base/'tmp'
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch, prefix='continuity-') as tmp:
        root = Path(tmp)
        refs = make(root)
        env = dict(os.environ, FOLION_LIVE_FIXTURES=tmp, FOLION_LIVE_MODELS=str(models),
                   FOLION_LIVE_BUNDLE_DIR=str(runtime), TMPDIR=tmp, FOLION_LONG_COUNT=str(len(refs)))
        subprocess.run(['npm','run','test:rust','--','onset_identity_replay','--','--nocapture'],
                       cwd=base,env=env,check=True)
        assert (root/'onset.ok').is_file()
        subprocess.run(['npm','run','test:rust','--','long_mandarin_speech','--','--nocapture'],
                       cwd=base,env=env,check=True)
        assert (root/'voice-probes.ok').is_file()
        data = json.loads((root/'long.json').read_text())
        assert len(data)==len(refs)
        errors = count = 0
        failures = []
        for (kind,ref,voices),row in zip(refs,data):
            txt = ''.join(turn['text'] for turn in row)
            expected, actual = normalized(ref), normalized(txt)
            diff = distance(expected, actual)
            ids = [t["speaker"] for t in row]
            if not row or any(not t["text"].strip() for t in row):
                failures.append(f"{kind} 存在漏转或空转写")
            if len(set(voices))==1:
                if set(ids) != {1}:
                    failures.append(f"{kind} 同一人未保持同一声纹")

                errors+=diff
                count+=len(expected)
            elif ids != [v+1 for v in voices]:
                failures.append(f"{kind} 问答被错误拆分或合并")
            print(f"{kind} 识别片段 {len(row)}，声纹分组 {[s['speaker'] for s in row]}，"
                  f"待核 {sum(t['review'] for t in row)}，规范化字错 {diff}/{len(expected)}", flush=True)
        print(f"4段独白规范化字错率 {errors}/{count} = {errors/count:.1%}")
        out=scratch/('long-speech-'+datetime.now().strftime('%Y%m%d-%H%M%S')+'.json')
        out.write_text(json.dumps(dict(runtime=str(runtime),reference=refs,observed=data),
                                  ensure_ascii=False,indent=2))
        print(out)
        if failures:
            raise SystemExit("；".join(failures))


if __name__=='__main__':
    main()
