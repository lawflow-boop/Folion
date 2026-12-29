"""Check a near-sounding pair on unrelated synthetic sentences.

The registration WAV and the two warm-up utterances stay fixed. The extra
speaker key never enters the Rust matcher. Only this offline scorer knows it.
"""
import argparse
from collections import Counter
import json
from pathlib import Path
import tempfile
import wave
import check_hearing_speaker_drift as test

PHRASES = [
    "我们昨天已经把全部材料交给了对方，下午还要进行一次补充核对。",
    "租金是按月支付的，不过这个月的发票还没有开出来。",
    "这份清单和之前的版本不完全一致，请对照一下最后两项。",
    "双方都同意在月底交付第一批设备，我当时也在现场。",
    "运输途中没有发现任何问题，送到仓库以后就由他们安排了。",
    "今天我还需要说明一下收到这封邮件之后发生的事情。",
]
CHECK = [
    "请记录一下我们对第三组证据的补充意见。",
    "项目负责人一直没有收到书面通知，所以工程仍在继续。",
    "我方提交的收货记录和今天看到的材料差了一张。",
    "双方各自保管一份样品，剩下的由现场人员带回去。",
    "我当时没有参加验收，不清楚谁在现场签的字。",
    "请问这两张照片拍摄的地点是同一个仓库吗？",
    "我们希望在下次核对时一并出示原始文件。",
    "这是第二次协商的经过，当时并没有达成新的协议。",
]


def create(root, phrases):
    test.fixtures(root)
    manifest = json.loads((root / "manifest.json").read_text())
    truth = {}
    cases = []
    start = 100
    for n, words in enumerate(phrases):
        for v in [0, 4]:
            i = start + 2*n + int(v == 4)
            speed = 180 + 10 * (n % 6)
            pcm = test.channel(test.synth_text(root, i, v, words, speed), 490+v+n, .24, 24, .38)
            with wave.open(str(root / f"clip-{i}.wav"), "wb") as wav:
                wav.setparams((1, 2, test.RATE, 0, "NONE", ""))
                wav.writeframes(pcm.tobytes())
            truth[str(i)] = v
            for k in [12, 19, i]:
                cases.append(dict(test=f"series-{i}", clip=k, pause=530, uncertain=False, forced=False))
    manifest["paths"] = cases
    (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    (root / "truth.json").write_text(json.dumps(truth), encoding="utf-8")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--calibration",action="store_true",help="Repeat development inputs instead of the separate evaluation set")
    parser.add_argument("--reuse", type=Path)
    args=parser.parse_args()
    scratch=test.REPO/"tmp"
    scratch.mkdir(exist_ok=True)
    if scratch.is_symlink(): raise SystemExit("测试目录不能为符号链接")
    if args.reuse:
        root=args.reuse.resolve(strict=True)
        if root.parent!=scratch or not root.name.startswith('drift-near-'):
            raise SystemExit("仅可复用同一工作区的近声线模拟样本")
    else:
        root=Path(tempfile.mkdtemp(prefix="drift-near-",dir=scratch))
        create(root, PHRASES if args.calibration else CHECK)
    print("合成样本",root,flush=True)
    path=root/'truth.json'
    if not path.is_file() or path.is_symlink(): raise SystemExit("缺少本机合成声线对照表")
    truth=json.loads(path.read_text())
    result=test.run(root,"registered_speaker_drift_replay",1)
    counts={v:Counter() for v in (0,4)}
    for row in result["turns"]:
        voice=truth.get(str(row["clip"]))
        if voice is not None:
            counts[voice][row["final"]]+=1
    assert sum(sum(c.values()) for c in counts.values())==len(truth)
    for voice,c in counts.items():
        print(test.VOICES[voice],"归入登记人",c['registered'],"其他声线",c['other'],"待核",c['pending'])
    print('仅反映这组模拟声线。暖场发言不计分，待核不算认对。')


if __name__ == '__main__':
    main()
