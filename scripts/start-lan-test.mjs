/** Disposable synthetic LAN only; creates a short-lived test CA and private host key locally.
 * Never installs trust, opens firewall ports, uploads files or modifies system configuration. */
import {networkInterfaces,homedir} from 'node:os';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {existsSync,mkdirSync,readFileSync,writeFileSync,rmSync,lstatSync} from 'node:fs';
import {execFileSync,spawn} from 'node:child_process';
import {randomBytes,X509Certificate} from 'node:crypto';
import {createInterface} from 'node:readline/promises';
import {isIP} from 'node:net';
const root=dirname(fileURLToPath(import.meta.url)),args=process.argv.slice(2),flags=new Set(['--prepare-only']);
const opts=new Map();for(let i=0;i<args.length;i++){const k=args[i];if(flags.has(k))opts.set(k,true);else if(['--ip','--port','--state-dir','--backup-dir'].includes(k)&&i+1<args.length)opts.set(k,args[++i]);else throw Error('Unknown option: '+k)}
const privateIP=ip=>{if(isIP(ip)!==4)return false;const a=ip.split('.').map(Number);return a[0]===10||a[0]===127||a[0]===192&&a[1]===168||a[0]===172&&a[1]>=16&&a[1]<=31};
let ip=opts.get('--ip'),choices=[];try{choices=Object.values(networkInterfaces()).flat().filter(a=>a&&a.family==='IPv4'&&!a.internal&&privateIP(a.address)).map(a=>a.address)}catch{if(!ip?.startsWith('127.'))throw Error('Cannot inspect LAN interfaces. Try on the host computer.')}
if(!ip){if(!process.stdin.isTTY)throw Error('Pass --ip with the private LAN IPv4 address');const prompt=createInterface({input:process.stdin,output:process.stdout});console.log('Local IPv4 addresses: '+(choices.join(', ')||'not detected'));ip=(await prompt.question('Enter the host IPv4 address (or 127.0.0.1 for this computer only): ')).trim();prompt.close()}
if(!privateIP(ip)||!ip.startsWith('127.')&&!choices.includes(ip))throw Error('Choose a private IPv4 assigned to this computer; no public binding.');
const port=Number(opts.get('--port')??8443);if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Use a port from 1024 to 65535.');
if(Number(process.versions.node.split('.')[0])!==24)throw Error('Node.js 24 is required.');
const state=resolve(String(opts.get('--state-dir')??join(homedir(),'.sncms-lan-test'))),data=join(state,'data'),backup=resolve(String(opts.get('--backup-dir')??join(state,'backup'))),tls=join(state,'tls-'+ip.replace(/\./g,'-'));
for(const folder of [state,data,backup]){mkdirSync(folder,{recursive:true,mode:0o700});if(lstatSync(folder).isSymbolicLink())throw Error('Refusing symbolic link: '+folder)}
const keyFile=join(state,'backup-key.bin');if(!existsSync(keyFile))writeFileSync(keyFile,randomBytes(32),{flag:'wx',mode:0o600});if(lstatSync(keyFile).isSymbolicLink()||readFileSync(keyFile).length!==32)throw Error('Invalid backup key.');
const ca=join(tls,'sncms-test-ca.crt'),cert=join(tls,'server.crt'),key=join(tls,'server.key'),caKey=join(tls,'temporary-ca.key'),csr=join(tls,'server.csr'),ext=join(tls,'server.ext');
function findOpenSSL(){const paths=[process.env.OPENSSL_BIN,'openssl',...(process.platform==='win32'?[join(process.env.ProgramFiles??'C:\\Program Files','Git','usr','bin','openssl.exe'),join(process.env.ProgramFiles??'C:\\Program Files','Git','mingw64','bin','openssl.exe')]:[])].filter(Boolean);for(const p of paths)try{execFileSync(p,['version'],{stdio:'ignore'});return p}catch{}throw Error('OpenSSL is required to generate the temporary test certificate. Install it or Git for Windows while online, then retry.')}
if(!existsSync(tls)){
 const openssl=findOpenSSL();mkdirSync(tls,{mode:0o700});
 const run=(...a)=>execFileSync(openssl,a,{cwd:tls,stdio:['ignore','ignore','pipe'],windowsHide:true});
 try{
  run('req','-x509','-newkey','rsa:3072','-nodes','-sha256','-days','7','-batch','-subj','/CN=SNCMS Disposable LAN Test CA','-addext','basicConstraints=critical,CA:TRUE,pathlen:0','-addext','keyUsage=critical,keyCertSign,cRLSign','-addext','subjectKeyIdentifier=hash','-keyout',caKey,'-out',ca);
  run('req','-newkey','rsa:2048','-nodes','-sha256','-batch','-subj','/CN=SNCMS Disposable LAN Test Server','-keyout',key,'-out',csr);
  writeFileSync(ext,'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:'+ip+'\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\n',{flag:'wx',mode:0o600});
  run('x509','-req','-in',csr,'-CA',ca,'-CAkey',caKey,'-CAcreateserial','-out',cert,'-days','7','-sha256','-extfile',ext);
  run('verify','-CAfile',ca,'-verify_ip',ip,cert);
 }catch(e){console.error('Certificate creation failed; do not trust incomplete files.');throw e}
 finally{for(const file of [caKey,csr,ext,join(tls,'sncms-test-ca.srl')])if(existsSync(file))rmSync(file)}
}
for(const file of [ca,cert,key])if(!existsSync(file)||lstatSync(file).isSymbolicLink())throw Error('Incomplete TLS state; remove only the temporary TLS folder after reviewing it, then regenerate.');
const x509=new X509Certificate(readFileSync(cert)),rootCA=new X509Certificate(readFileSync(ca));
if(!x509.checkIP(ip)||!rootCA.ca||!x509.verify(rootCA.publicKey)||Date.now()<Date.parse(x509.validFrom)||Date.now()>Date.parse(x509.validTo)||Date.now()>Date.parse(rootCA.validTo))throw Error('Temporary certificate expired or invalid. Remove the old CA trust on test devices and regenerate only the TLS folder.');
const origin='https://'+ip+':'+port;
console.log('Synthetic LAN: '+origin);
console.log('Trust ONLY this public test CA on your test devices: '+ca);
console.log('Verify its SHA-256 fingerprint: '+rootCA.fingerprint256);
console.log('CA expires: '+rootCA.validTo+'; remove trust after testing.');
console.log('Do not distribute '+key+' or '+keyFile);
console.log('Encrypted backup folder: '+backup+' (choose separate media for recovery acceptance).');
if(opts.has('--prepare-only'))process.exit(0);
if(!existsSync(join(root,'server.mjs')))throw Error('Run this script inside the unpacked offline bundle.');
const initial=!existsSync(join(data,'sncms.sqlite')),password=initial?(process.env.SNCMS_DEMO_PASSWORD??randomBytes(18).toString('base64url')):undefined;
if(initial){if(password.length<16)throw Error('Demo password must be at least 16 characters.');console.log('First-start practice password (keep privately, do not reuse): '+password);console.log('Example users: demo.manager, demo.judge, demo.judgeb, demo.chief, demo.research, demo.delivery.')}
const env={...process.env,SNCMS_OFFLINE_SYNTHETIC:'1',SNCMS_OFFLINE_PRODUCT:'1',SNCMS_DATA_DIR:data,SNCMS_ORIGIN:origin,SNCMS_BIND:ip,SNCMS_TLS_CERT:cert,SNCMS_TLS_KEY:key,SNCMS_BACKUP_DIR:backup,SNCMS_BACKUP_KEY_FILE:keyFile};
delete env.SNCMS_DEMO_PASSWORD;if(password)env.SNCMS_DEMO_PASSWORD=password;
for(const k of ['SNCMS_PAPER_DIR','SNCMS_PAPER_KEY_FILE','SNCMS_VOLUNTEER_KEY_FILE','SNCMS_REGISTRATION_KEY_FILE'])delete env[k];
const child=spawn(process.execPath,[join(root,'server.mjs')],{cwd:root,env,stdio:'inherit',windowsHide:false});
child.on('error',e=>{console.error('Local server failed to start:',e.message);process.exitCode=1});
for(const event of ['SIGINT','SIGTERM'])process.once(event,()=>{if(child.exitCode===null)child.kill(event)});
child.on('exit',(code,signal)=>{process.exitCode=code??(signal?1:0)});
