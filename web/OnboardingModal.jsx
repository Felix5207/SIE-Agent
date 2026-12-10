import React,{useState} from 'react';
import {ConnectionSettings} from './ConnectionSettings.jsx';
import {getDesktop} from './desktop-bridge.js';

export function OnboardingModal({Modal,info,health,onChanged,onManage,onClose}) {
  const [step,setStep]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const finish=async()=>{try{await getDesktop().dismissOnboarding(true);onClose();}catch(e){setError(e.message);}};
  return <Modal title={`欢迎使用 SIE-Agent · ${step+1}/3`} wide onClose={()=>!busy&&finish()}><div className="desktop-onboarding modal-content">
    {error&&<p role="alert">{error}</p>}
    {step===0?<><h3>确认本地数据目录</h3><p>当前工作区：{info.activeWorkspace?.name}</p><p className="desktop-path">{info.activeWorkspace?.path}</p><button className="button" onClick={onManage}>更改 / 管理目录</button></>:<><h3>{step===1?'配置提取模型 API':'配置 MinerU 解析服务'}</h3><p>{(step===1?health?.configured?.model:health?.configured?.mineru)?'已就绪':'未配置'}</p><ConnectionSettings key={step} initialCategory={step===1?'models':'mineru'} onChanged={onChanged} onBusyChange={setBusy}/></>}
    <footer className="desktop-actions"><button className="button" disabled={busy} onClick={finish}>稍后配置（先进入工作区）</button>{step>0&&<button className="button" disabled={busy} onClick={()=>setStep(step-1)}>上一步</button>}{step<2?<button className="button primary" disabled={busy} onClick={()=>setStep(step+1)}>下一步</button>:<button className={`button ${health?.configured?.model&&health?.configured?.mineru?'primary':''}`} disabled={busy} onClick={finish}>完成配置，开始使用</button>}</footer>
  </div></Modal>;
}
