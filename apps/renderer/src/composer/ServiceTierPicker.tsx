import { useEffect } from "react";
import { useOwnerRef, useOwnerState, useSessionLifetime } from "../conversationWorkspace/SessionSurface";
import type { StudioClient, SessionId } from "@omp-studio/client-contract";
import type { SessionTier, SessionTierState } from "@omp-studio/studio-protocol";
import { usePreviewMode } from "../preview/PreviewContext";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { getPreviewServiceTier } from "../preview/sessionGuiPreview";
import { Icon } from "../icons";
import { useComposerPopover } from "./useComposerPopover";
import "./composerSpeed.css";

export function ServiceTierPicker({ client, sessionId, available, modelKey }: { client: StudioClient; sessionId: string | undefined; available: boolean; modelKey: string }) {
 const {preview,marks}=usePreviewMode();const {resolvedLanguage}=useI18n();const zh=resolvedLanguage==="zh";
 const { scope } = useSessionLifetime();
 const [state, setState] = useOwnerState<SessionTierState>(scope);
 const [open, setOpen] = useOwnerState(scope, false);
 const panel = useComposerPopover(open, { align: "right" });
 const [busy, setBusy] = useOwnerState(scope, false);
 const [error, setError] = useOwnerState(scope, "");
 const epoch = useOwnerRef(scope, 0);
 useEffect(()=>{const generation=++epoch.current;setState(preview?getPreviewServiceTier(zh):undefined);setError("");setBusy(false);
  if(!preview&&available&&sessionId){setBusy(true);void (async()=>{try{const handle=await client.command("session.tier.get",{sessionId});const value=await waitReceipt<{result:SessionTierState}>(client,handle.requestId);if(epoch.current===generation)setState(value.result);}catch(cause){if(epoch.current===generation)setError(hostErrorMessage(cause,zh?"档位不可用":"Service tiers unavailable"));}finally{if(epoch.current===generation)setBusy(false);}})();}
  return ()=>{epoch.current++;};
 },[scope,client,sessionId,modelKey,available,preview,zh]);
 const labels={standard:zh?"标准":"Standard",slow:"Slow",priority:"Priority",ultrafast:"Ultrafast"};
 const change=async(tier:SessionTier)=>{if(!state||busy)return;if(preview){setState({...state,configured:tier,effective:tier});return;}if(!sessionId||!available)return;const generation=epoch.current;setBusy(true);setError("");try{const handle=await client.command("session.tier.set",{sessionId:sessionId as SessionId,selector:state.selector,tier});const value=await waitReceipt<{result:SessionTierState}>(client,handle.requestId);if(epoch.current===generation)setState(value.result);}catch(cause){if(epoch.current===generation)setError(hostErrorMessage(cause,zh?"档位切换失败":"Could not change service tier"));}finally{if(epoch.current===generation)setBusy(false);}};
 return <div className="composer-tier" style={{position:"relative"}}>
  <button className="icon-btn small" aria-expanded={open} aria-label={zh?"服务档位":"Service tier"} aria-description={state?labels[state.effective]:undefined} data-tip={`${zh?"服务档位":"Service tier"}${state?`: ${labels[state.effective]}`:""}`} onClick={()=>setOpen(!open)}><Icon name={state?.effective==="slow"?"clock":"zap"} extra="sm" /></button>
  {open?<div ref={panel} className="menu composer-speed-menu" role="dialog" aria-label={zh?"服务档位":"Service tier"}>
   <p className="small muted">{preview&&marks?(zh?"演示":"Demo"):zh?"仅当前会话":"Current session only"}</p>
   {!preview&&!available?<p role="status">{zh?"当前 Runtime 不支持服务档位面板":"This Runtime does not support service tiers"}</p>:null}
   {state?<><p className="small">{zh?"配置":"Configured"}: {state.configured} · {zh?"生效":"Effective"}: {labels[state.effective]}</p>{state.choices.map(choice=><button key={choice.id} className="btn small outline" disabled={busy||!choice.available} title={choice.reason} aria-pressed={state.effective===choice.id} onClick={()=>void change(choice.id)}>{labels[choice.id]}</button>)}{state.usageStatus?<p role="status">{state.usageStatus}</p>:null}</>:null}
   {error?<p role="alert">{error}</p>:null}
  </div>:null}
 </div>;
}
