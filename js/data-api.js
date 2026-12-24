(function(){var cfg=window.DATA_API||{};
function waitUser(ms){return new Promise(function(res){var done=false;
function fin(u){if(!done){done=true;res(u||null);}}
try{var auth=window.firebase&&window.firebase.auth&&window.firebase.auth();
if(!auth)return fin(null);
if(auth.currentUser)return fin(auth.currentUser);
var un=auth.onAuthStateChanged(function(u){if(u){try{un();}catch(e){}fin(u);}});
setTimeout(function(){try{un();}catch(e){}fin(auth.currentUser);},ms||10000);
}catch(e){fin(null);}});}
function apiFetch(file,force){return waitUser(10000).then(function(user){
if(!user)throw new Error("no-user");
return user.getIdToken(!!force).then(function(token){
return fetch(cfg.base+"/api/data/"+file,{cache:"no-store",
headers:{Authorization:"Bearer "+token}});});});}
window.dataFetch=function(url,opts){
if(!cfg.enabled||!/^data\/[a-z0-9_]+\.json/.test(url))return fetch(url,opts);
var file=url.split("?")[0].split("/")[1];
return apiFetch(file,false).then(function(r){
if(r.status===401)return apiFetch(file,true);
return r;}).then(function(r){
if(!r.ok)throw new Error("api "+r.status);
return r;}).catch(function(e){
console.warn("[data-api] "+file+" failed, fallback public",e);
return fetch(url,opts);});};})();
