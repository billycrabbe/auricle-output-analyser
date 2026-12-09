// Runs a page in WebKit (the engine LUNA uses on macOS) in a hidden window, where WebKit gives
// no animation frames and throttles timers, and prints the panel state each second. Catches a
// live meter that only redraws on requestAnimationFrame (it froze in LUNA). Chrome cannot.
//   swiftc -O tests/webkit-check.swift -o tests/bin-webkit-check && python3 -m http.server 8765 &
//   ./tests/bin-webkit-check "http://127.0.0.1:8765/tests/demo.html" 5   -> "max" and "lvl" must move

import Cocoa
import WebKit
class H: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { print("JS:", m.body); fflush(stdout) }
}
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let h = H()
let cfg = WKWebViewConfiguration()
cfg.websiteDataStore = .nonPersistent()
let hook = """
(function(){const post=(k,a)=>{try{webkit.messageHandlers.log.postMessage(k+' '+Array.from(a).map(x=>{try{return typeof x==='string'?x:JSON.stringify(x)}catch(e){return String(x)}}).join(' '))}catch(e){}};
['log','warn','error'].forEach(k=>{const o=console[k];console[k]=function(){post(k,arguments);o.apply(console,arguments)}});
addEventListener('error',e=>post('onerror',[e.message+' @'+e.filename+':'+e.lineno]));
addEventListener('unhandledrejection',e=>post('reject',[String(e.reason&&e.reason.stack||e.reason)]));
let raf=0;const t=()=>{raf++;requestAnimationFrame(t)};requestAnimationFrame(t);let to=0;setInterval(()=>to++,100);
setInterval(()=>post('state',[JSON.stringify({status:document.getElementById('status')?.textContent,max:document.getElementById('liveMax')?.textContent,avg:document.getElementById('liveAvg')?.textContent,lvl:document.querySelector('#liveL .lvl')?.style.transform,diag:globalThis.DIAG,raf,to,vis:document.visibilityState})]),1000);})();
"""
cfg.userContentController.addUserScript(WKUserScript(source: hook, injectionTime: .atDocumentStart, forMainFrameOnly: true))
cfg.userContentController.add(h, name: "log")
let win = NSWindow(contentRect: NSRect(x: -3000, y: 0, width: 420, height: 800), styleMask: [.borderless], backing: .buffered, defer: false)
let wv = WKWebView(frame: win.contentView!.bounds, configuration: cfg)
win.contentView!.addSubview(wv)
win.orderFrontRegardless()
wv.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
DispatchQueue.main.asyncAfter(deadline: .now() + Double(CommandLine.arguments[2])!) { exit(0) }
app.run()
