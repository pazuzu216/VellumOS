// 6.88 Trubadurix 4/09/21
var reboottimer;
var t;
var refreshTimer;
var replayGeneration = 0;
var tfocus_terning;                       // Global variable for the scripts timeout events.
var tfocus_hjelp;
var watchdogcnt=0;
var watchdogtimer;
var SuperWatchdogtimer;
var HyperWatchdogtimer;
var ErrorResetTimer;
var loadtokenTimer;
var tt;
var tt_in_use=false;
var justloaded=true;
var lastseenerror="xxxx";
var reqHTML = new XMLHttpRequest();
var reqFP = new XMLHttpRequest();
var req = new XMLHttpRequest();
var HyperHTML = new XMLHttpRequest();
var FP_Type = 1;
var lastpos=0;
var Users=new Array();
var Cards=new Array();
var TmpText='';
var withoutCommand="";
var diceposcnt=0;
var gbgColor = "white";
var gfgColor = "black";
var galColor;
var glcColor;
var gvlColor;
var LogPos=0;
var LogPosUser=0;
var StatON=false;
var LogON=false;
var LastReset=new Date();
var LastWatchdog=new Date();
var LastRefreshHTML=new Date();
var LastRefreshHTMLfastCnt=0;
var isCtrl = false;
var PrintFineLength;
var PrintFineCache = new Array();
var LastErrorText;
var mdvcversion;
var orgTerning='';
var gsubdata,gtype,gadd;


var systemLogos = ['diceani2.gif', 'd6.gif', 'gurps.gif', 'MutantAniSmal.gif', 'tl.gif',
                   'b5.gif', 'wod.gif', 'wod.gif', 'loop.gif', 'm0.gif', 'labyrinth.gif', 'ss.gif'];
var system_navn  = new Array ('generelt','d6','gurps','mutant','tl','b5','wod','wodv2','loop','m0','labyrinth','ss');
function get_formular() {
    var lsys=Les("system")+1;
    var currentUrl = window.location.href;
    if(currentUrl.indexOf('?')>-1) currentUrl=currentUrl.split('?')[0];
    var jtxt = JSON.parse(loadFromServer(currentUrl+'sheet/'+lsys+'/releases.txt'));
    var usertype=(document.getElementById('passord')!==null)?"GM":"Player";
    var tmp='';
    if(jtxt['defined']) {
        var jtxt2=jtxt[usertype]
        for (const system of jtxt2['subsystem']) {
            for (const branch of jtxt2[system]['Brances']) {
                for (const version of jtxt2[system][branch]['versions']) {
                    tmp+='<B>Formular: '+system+', '+branch+', v'+parseInt(version)/100+' <A href onclick="return formular_oppdater(\''+jtxt2[system][branch][version]['url']+'\',\''+jtxt2[system][branch][version]['protect']+'\');">Hent</A></B><BR>';  
                }
            }
        }
    } else tmp+='<B>No forms saved</B><BR>';
    tmp+='<A href onclick="javascript:{document.getElementById(\'hjelp\').innerHTML=\'\';return false;}">close</A><BR>';
    SetInnerHTML('hjelp',tmp);
}
function formular_oppdater(url,protect) {
    var apro=protect.split(',');
    ClearHelp();
    var bin=LZString.decompressFromUTF16(loadFromServer(url));
    var MyTokens=TokensToDictionary();
	for(var k of apro) {
		if(k in MyTokens) {
			var regexclean4=new RegExp('(?<=^'+k+':).*','mi'); 
			if(regexclean4.exec(bin)) bin=bin.replace(regexclean4,MyTokens[k]);
			else bin+='\n'+k+':'+MyTokens[k];
		} else {
			var regexclean2=new RegExp('^'+k+'$','gmi');
			for(var kk in MyTokens)
				if(kk.match(regexclean2)) {
					var regexclean3=new RegExp('(?<=^'+kk+':).*','mi'); 
					if(bin.match(regexclean3)) bin=bin.replace(regexclean3,MyTokens[kk]);
					else bin+='\n'+kk+':'+MyTokens[kk];
				}
		}
	}
	Save_Token_Edit(bin);
	dawn();
    location.reload();
	return false;
}
function loadFromServer(filePath) {
    var result = null;
    var xmlhttp = new XMLHttpRequest();
    xmlhttp.open("GET", filePath, false);
    xmlhttp.setRequestHeader("Cache-Control","no-cache, no-store, must-revalidate");
	xmlhttp.setRequestHeader("Pragma","no-cache");
	xmlhttp.setRequestHeader("Expires","0");
    xmlhttp.send();
    if (xmlhttp.status==200) {
      result = xmlhttp.responseText;
    }
    return result;
}
function add_log(txt) {
    if(LogON){
        var nowtime=new Date;
        SetInnerHTML("log",nowtime.toString()+' - '+txt+'<BR>'+LesInnerHTML("log"));
    }
}
function add_log2(txt) {
    SetInnerHTML("log",txt+'<BR>'+LesInnerHTML("log"));
}
function get_cookie(Name) {
    var search = Name + "="
    var returnvalue = "";
    if (document.cookie.length > 0) {
        offset = document.cookie.indexOf(search)
        // if cookie exists
        if (offset != -1) {
            offset += search.length
            // set index of beginning of value
            end = document.cookie.indexOf(";", offset);
            // set index of end of cookie value
            if (end == -1) end = document.cookie.length;
                returnvalue=unescape(document.cookie.substring(offset, end))
        }
    }
    return returnvalue;
}
function set_cookie(Name,Value) {
    document.cookie=Name+"="+Value;
}
function GetBrowserTab() {
    return sessionStorage.getItem('TS_BrowserTag') || '';
}
function TagBrowser() {
    var Current_Tag = sessionStorage.getItem('TS_BrowserTag');
    if(!Current_Tag) {
        var d=new Date();
        var tmpstr=d.getFullYear()+d.toString()+d.getMilliseconds()+Math.random().toString(36).substr(2,9)+Les("navn");
        var nytmpstr=tmpstr.replace(/ /g,"_");
        sessionStorage.setItem('TS_BrowserTag',nytmpstr);
    }
}
function GetLogCount(name) {
	return localStorage.getItem('mdvc_ts_log_count_'+name);
}
function AddLog(name,text,sys) {
	var count=GetLogCount(name);
	if(count=='') {
		localStorage.setItem('mdvc_ts_log_count_'+name, '0');
		count=0;
	}
	if((name=='navn')&&(text==GetLog('navn',GetLogCount('navn')))){
	    return count;
	} else {
    	count++
    	localStorage.setItem('mdvc_ts_log_'+name+'_entry'+count, text);
        localStorage.setItem('mdvc_ts_log_sys_'+name+'_entry'+count, sys);
    	localStorage.setItem('mdvc_ts_log_count_'+name,count);
    	return count;
   }
}
function GetLog(name,count) {
	return localStorage.getItem('mdvc_ts_log_'+name+'_entry'+count);
}
function GetLogSys(name,count) {
    return localStorage.getItem('mdvc_ts_log_sys_'+name+'_entry'+count);
}
function GetLogCount2(name) {
    return localStorage.getItem('mdvc_ts_log2_count_'+name);
}
function AddLog2(name,text) {
    var count=GetLogCount2(name);
    if(count=='') {
        localStorage.setItem('mdvc_ts_log2_count_'+name, '0');
        count=0;
    }
    count++
    localStorage.setItem('mdvc_ts_log2_'+name+'_entry'+count, text);
    localStorage.setItem('mdvc_ts_log2_count_'+name,count);
    return count;
}
function GetLog2(name,count) {
    return localStorage.getItem('mdvc_ts_log2_'+name+'_entry'+count);
}
async function RerefreshLog2(name) {
    const generation = ++replayGeneration;
    const count = GetLogCount2(name);
    for (let i = 0; i <= count; i++) {
        const entry = GetLog2(name, i);
        if (entry) idice.addraw(entry);
        if (mdvcversion) {
            // Keep yielding between MDVC entries without spinning the CPU.
            await Promise.resolve();
            if (generation !== replayGeneration) return;
        }
    }
    printfineRP(idice);
}
function ClearLog2() {
    localStorage.clear();
}
function CleanLog2(name) {
    cnt=0;
    miss=0;
    while(miss<10) {
        val=localStorage.getItem('mdvc_ts_log2_'+name+'_entry'+cnt);
        if(val!=null) {
            localStorage.removeItem('mdvc_ts_log2_'+name+'_entry'+cnt);
            cnt++;
            miss=0;
        } else {
            cnt++;
            miss++;
        }
    }
    localStorage.setItem('mdvc_ts_log2_count_'+name,0);
}
function TrimLog2(name) {
    items=localStorage.getItem('mdvc_ts_log2_count_'+name);
    cnt=0;
    cnt_ny=1;
    miss=0;
    while(miss<10) {
        val=localStorage.getItem('mdvc_ts_log2_'+name+'_entry'+cnt);
        if(val!=null) {
            localStorage.removeItem('mdvc_ts_log2_'+name+'_entry'+cnt);
            lsSize=JSON.stringify(localStorage).length/(1024*1024);
            if(((val.length<256)||(lsSize<4))&&(items<100)) {
                localStorage.setItem('mdvc_ts_log2_'+name+'_entry'+cnt_ny,val);
                cnt_ny++;
            }
            items--;
            cnt++;
            miss=0;
        } else {
            cnt++;
            miss++;
        }
    }
    localStorage.setItem('mdvc_ts_log2_count_'+name,cnt_ny-1);
}
function TrimLog(name) {
    items=localStorage.getItem('mdvc_ts_log_count_'+name);
    cnt=0;//                    mdvc_ts_SL_log_count_terning
    cnt_ny=1;
    miss=0;
    while(miss<10) {
        val=localStorage.getItem('mdvc_ts_log_sys_'+name+'_entry'+cnt);
        val2=localStorage.getItem('mdvc_ts_log_'+name+'_entry'+cnt);
        if((val!=null)&&(val2!=null)) {
            localStorage.removeItem('mdvc_ts_log_sys_'+name+'_entry'+cnt);
            localStorage.removeItem('mdvc_ts_log_'+name+'_entry'+cnt);
            if((val2.length<256)&&(items<100)) {
                localStorage.setItem('mdvc_ts_log_sys_'+name+'_entry'+cnt_ny,val);
                localStorage.setItem('mdvc_ts_log_'+name+'_entry'+cnt_ny,val2);
                cnt_ny++;
            }//mdvc_ts_SL_log_sys_terning_entry1
            items--;
            cnt++;
            miss=0;
        } else {
            cnt++;
            miss++;
        }
    }
    localStorage.setItem('mdvc_ts_log_count_'+name,cnt_ny-1);
}
function CompressLog() {
    // Older entries may hold several lines. Keep their order for equal timestamps.
    const stamp = /(?<=[#,])(\d\d)\/(\d\d)\/(\d{4}) (\d\d:\d\d:\d\d,\d{3})(?=[, ])/;
    const previous = [];
    const lines = new Map();
    for (let i = 0, missing = 0; missing < 10; i++) {
        const value = GetLog2('data', i);
        if (value === null) {
            missing++;
            continue;
        }
        missing = 0;
        previous[i] = value;
        for (const line of value.split(/\r?\n/)) {
            if (!line || lines.has(line)) continue;
            const match = stamp.exec(line);
            // Do not rewrite unfamiliar log formats.
            if (!match) return;
            lines.set(line, match[3]+match[2]+match[1]+match[4]);
        }
    }
    const records = Array.from(lines.keys()).sort((a, b) => lines.get(a).localeCompare(lines.get(b)));
    for (let i = 0; i < records.length; i++) {
        if (previous[i+1] !== records[i]) {
            localStorage.setItem('mdvc_ts_log2_data_entry'+(i+1), records[i]);
        }
    }
    if (GetLogCount2('data') !== String(records.length)) {
        localStorage.setItem('mdvc_ts_log2_count_data', records.length);
    }
    for (let i = records.length + 1; i < previous.length; i++) {
        if (previous[i] !== undefined) localStorage.removeItem('mdvc_ts_log2_data_entry'+i);
    }
}
function popt(n) {
//mdvc_ts_log_terning_entry[1...X]
//mdvc_ts_log_sys_terning_entry[1...X]
//mdvc_ts_log_count_terning=[X]
    for (let i=1;i<=n;i++) {
        localStorage.setItem('mdvc_ts_log_terning_entry'+i,i+'t');
        localStorage.setItem('mdvc_ts_log_sys_terning_entry'+i,'0');
        localStorage.setItem('mdvc_ts_log_count_terning',i);
    }
}
document.onkeydown = function() {
	SuperWatchdog();
	var element = document.querySelector(":focus");
	if(element.name=='terning') {
		if(event.keyIdentifier=='Down') {
			var count=GetLogCount('terning');
			if(LogPos==-1){ LogPos=count; }
			if(LogPos<0) { LogPos=0; }
			if(LogPos<count){
				LogPos++;
				SettDice(GetLog('terning',LogPos));
			}
		}else if(event.keyIdentifier=='Up') {
			var count=GetLogCount('terning');
			if(LogPos==-1){ LogPos=count; }
			if(LogPos<1) { LogPos=1; }
			if((LogPos<=count)&&(LogPos>0)){
				SettDice(GetLog('terning',LogPos));
                LogPos--;
			}
		}
	} else if(element.name=='navn') {
		if(event.keyIdentifier=='Down') {
			var count=GetLogCount('navn');
			if(LogPosUser==-1){ LogPosUser=count; }
			if(LogPosUser<0) { LogPosUser=0; }
			if(LogPosUser<count){
				LogPosUser++;
				SettNavn(GetLog('navn',LogPosUser));
			}
		}else if(event.keyIdentifier=='Up') {
			var count=GetLogCount('navn');
			if(LogPosUser==-1){ LogPosUser=count; }
			if(LogPosUser<1) { LogPosUser=1; }
			if((LogPosUser<=count)&&(LogPosUser>0)){
				LogPosUser--;
				SettNavn(GetLog('navn',LogPosUser));
			}
		}
	}
}
function LesType(navn) {
    return document.getElementById(navn)?document.getElementById(navn).type:null;
}
function LesIndex(navn) {
    if(document.getElementById(navn)) {
        var x=document.getElementById(navn);
        return x.selectedIndex;
    } else return -1;
}
function LesInput(navn) {
    return document.getElementById(navn)?document.getElementById(navn).value:null;
}
function Les(navn) {
     try{
       Data_Type=LesType(navn);
       if(Data_Type=="select-one") {return LesIndex(navn);} else {return LesInput(navn);}
     }catch(err){
        return "";
     }
}
function SetIndex(navn,verdi) {
    if(document.getElementById(navn)) document.getElementById(navn).selectedIndex=verdi;
}
function SetInput(navn,verdi) {
    if(document.getElementById(navn)) document.getElementById(navn).value=verdi;
}
function ResetInput(navn) {
     SetInput(navn,"");
}
function Set(navn,verdi) {
     Data_Type=LesType(navn);
     if(Data_Type=="select-one"){
	        SetIndex(navn,verdi);
     } else {
      	SetInput(navn,verdi);
     }
}
function SetInnerHTML(navn,verdi) {
    if(document.getElementById(navn)) document.getElementById(navn).innerHTML=verdi;
}
function LesInnerHTML(navn) {
    return document.getElementById(navn)?document.getElementById(navn).innerHTML:"";
}
function EnableInput(navn,enable) {
    if(document.getElementById(navn)) document.getElementById(navn).disabled=!enable;
}
function LesEnableInput(navn) {
    return document.getElementById(navn)?(document.getElementById(navn).disabled==false):false;
}
function MyTrim(str) {
     return str.replace(/^\s+|\s+$/g, "");
}
var idice = new innputdice();
function innputdice() {
    // The legacy form defines Set(name, value), shadowing the native constructor.
    const seenLines = new Map();
	this.rawinput=[""];
	this.dato=[""];
	this.klokke=[""];
	this.resultat=[""];
	this.bruker=[""];
	this.system=[""];
	this.command=[""];		// Type of data stored
	this.statEnkelt=[""];
	this.statFlere=[""];
	this.tiddif=0;
	this.FortunePoints=0;
	this.addraw=addraw;
	this.clearraw=clearraw;
	this.lengthraw=lengthraw;
	this.readraw=readraw;
	this.writeraw=writeraw;
	this.readresultat=readresultat;
	this.readbruker=readbruker;
	this.readsystem=readsystem;
	this.readcommand=readcommand;
	this.readStatEnkel=readStatEnkel;
	this.readStatFlere=readStatFlere;
	this.readfortunepoints=readfortunepoints;
	this.addsubfromraw=addsubfromraw;
	this.sekdif=sekdif;
	this.lestid=lestid;
	this.lesdiftid=lesdiftid;
	this.isError=isError;
    function lengthraw() {
        return this.rawinput.length;
    }
    function lestid(pos) {
             if((pos>=0)&&(pos<this.lengthraw())){
                 var dato1=this.dato[pos];
                 var klokke1=this.klokke[pos];
                 // Defensive check for undefined/null values
                 if(!dato1 || !klokke1 || typeof dato1.substr !== 'function' || typeof klokke1.substr !== 'function') {
                     return new Date(0, 0, 0, 0, 0, 0, 0);
                 }
                 var da=parseInt(dato1.substr(0,2));
                 var ma=parseInt(dato1.substr(3,2));
                 var ar=parseInt(dato1.substr(6,4));
                 var ti=parseInt(klokke1.substr(0,2));
                 var mi=parseInt(klokke1.substr(3,2));
                 var se=parseInt(klokke1.substr(6,4));
                 var tu=parseInt(klokke1.substr(9,3));
                 var d = new Date(ar, ma, da, ti, mi, se, tu);
                 return d;
             }else{
                 var d = new Date(0, 0, 0, 0, 0, 0, 0);
                 return d;
             }
    }
	function lesdiftid(pos) {
			var orgtid = this.lestid(pos);
			var newtid = new Date();
			var tempsec = 0;
			tmpsec = orgtid.getTime() + this.tiddif;
			newtid.setTime(tmpsec);
			return newtid;
	}
	function sekdif(p1,p2) {
             if((p1>0)&&(p1<this.lengthraw())&&(p2>0)&&(p2<this.lengthraw())){
                     tid1=this.lestid(p1);
                     tid2=this.lestid(p2);
                     return (tid2.getTime()-tid1.getTime())/1000;
             }else{
                     return 0;
             }
	}
    function addraw(value) {
        const decoded = parse_rawinput(value).replace(/&#(\d+);/g, (m, n) => String.fromCharCode(n));
        for (const line of decoded.replace(/\r/g, '').split('\n')) {
            if (!line || seenLines.has(line)) continue;
            seenLines.set(line, true);
            this.rawinput.push(line);
            this.addsubfromraw(line);
        }
    }
    function addsubfromraw(rawvalue) {
	     if(rawvalue.length>0) {		// 0    1   2           3          4    5      6  7   8
	    	 if(rawvalue[0]=='#') {		// #,tst123,5,09/07/2012 02"0:54,601,FP_sett,10,100,10
	    		 						// #,tst123,0,09/07/2012 21:45:32,199,FP_use,1,-2,22,20
	    		 var mySplitResult=rawvalue.split(",");			// Data is seperated by comma
	    		 this.system.push(mySplitResult[2]);			// RPG system
	    		 var DatoOgKlokke=MyTrim(mySplitResult[3]+','+mySplitResult[4]);	// Date Time,thousands of seconds.
	    		 var SplitDatoOgKlokke=DatoOgKlokke.split(" ");						// Date and Time is seperated by a space.
	    		 var locDato=SplitDatoOgKlokke[0];									// Store date
	    		 var locKlokke=SplitDatoOgKlokke[1];								// Store time
                 var locBruker=MyTrim(mySplitResult[1].replace(/\\c/g,"\,"));			// User name, comma is escaped as \c
                 locBruker = locBruker.replace(/&#62;BR&#60;/,"");					// Remove line breaks for user name
                 this.dato.push(locDato);											// Add date
                 this.klokke.push(locKlokke);										// Add time
                 this.bruker.push(locBruker);										// Add user
                 if(mySplitResult[5]=='FP_sett') {									// The server has sett a new value for the FPs
                     this.command.push(1);												// Server setts players FPs.
                	 this.resultat.push(mySplitResult[5]+','+mySplitResult[6]+','+mySplitResult[7]+','+mySplitResult[8]);
                 } else if(mySplitResult[5]=='FP_use') {									// The player has used FPs
                	 this.command.push(2);											// The Player has used FPs
                	 this.resultat.push(mySplitResult[5]+','+mySplitResult[6]+','+mySplitResult[7]+','+mySplitResult[8]+','+mySplitResult[9]);
                 } else if(mySplitResult[5]=='WRITE') {									// Message
                	 this.command.push(3);
                	 this.resultat.push(mySplitResult[5]+','+mySplitResult[6]+','+mySplitResult[7]+','+mySplitResult[8]);
                 } else if(mySplitResult[5]=='CARDS') {									// CARDS commands
                    if(mySplitResult[6]=='PULL') {
                        this.command.push(4);
                        var locTmp='';
                        var lt=0;
                        for(lt=11;lt<mySplitResult.length;lt++) { locTmp+=','+mySplitResult[lt]; }
                        this.resultat.push(mySplitResult[6]+','+mySplitResult[7]+','+mySplitResult[8]+','+mySplitResult[9]+','+mySplitResult[10]+locTmp);
                    } else if(mySplitResult[6]=='PUSH') {
                        this.command.push(5);
                        var locTmp='';
                        var lt=0;
                        for(lt=10;lt<mySplitResult.length;lt++) { locTmp+=','+mySplitResult[lt]; }
                        this.resultat.push(mySplitResult[6]+','+mySplitResult[7]+','+mySplitResult[8]+','+mySplitResult[9]+locTmp);
                    } else if(mySplitResult[6]=='SWITCH') {
                        this.command.push(6);
                        this.resultat.push(mySplitResult[6]+','+mySplitResult[7]+','+mySplitResult[8]+','+mySplitResult[9]+','+mySplitResult[10]);
                    }
                 }
	    	 } else {
				 var mySplitResult=rawvalue.split("#");
				 this.system.push(mySplitResult[0]);
				 var tmpstr=rawvalue.substring(rawvalue.search("#")+1,rawvalue.length);
	             var mySplitResult=tmpstr.split("-");
	             if(mySplitResult.length>=2){
	                     var DatoOgKlokke=MyTrim(mySplitResult[0]);
	                     var SplitDatoOgKlokke=DatoOgKlokke.split(" ");
	                     var locDato=SplitDatoOgKlokke[0];
	                     var locKlokke=SplitDatoOgKlokke[1];
	                     var locResultat=""
	                     for(c=1;c<mySplitResult.length;c++){
	                             locResultat+=mySplitResult[c];
	                             if(c<(mySplitResult.length-1)) locResultat+="-";
	                     }
	                     var mySplitResult2=locResultat.split("#");
	                     var locBruker=""
	                     for(c=2;c<mySplitResult2.length;c++){
	                             locBruker+=mySplitResult2[c];
	                             if(c<(mySplitResult2.length-1)) locBruker+="#";
	                     }
	                     locBruker=MyTrim(locBruker);
	                     locResultat=mySplitResult2[0];
	                     this.dato.push(locDato);
	                     this.klokke.push(locKlokke);
	                     this.resultat.push(locResultat);
						 if(locBruker.search(/&#62;BR&#60;/)==(locBruker.length-12)){
						 	locBruker = locBruker.replace(/&#62;BR&#60;/,"");
						 }
	                     this.bruker.push(locBruker);
	                     this.command.push(0);											// Dice type

	                     // Stat data (may not exist for all message types)
	                     var rawstat=mySplitResult2[1];
	                     if(rawstat) {
	                         var splicrawstat=rawstat.split("|");
                             this.statEnkelt.push(splicrawstat[0] || "");
                             this.statFlere.push(splicrawstat[1] || "");
                         } else {
                             this.statEnkelt.push("");
                             this.statFlere.push("");
                         }
	             } else {
	                     // Line doesn't match expected format - push placeholders to keep arrays in sync
	                     var now = new Date();
	                     var locDato = now.getDate().toString().padStart(2,'0') + "/" + (now.getMonth()+1).toString().padStart(2,'0') + "/" + now.getFullYear();
	                     var locKlokke = now.getHours().toString().padStart(2,'0') + ":" + now.getMinutes().toString().padStart(2,'0') + ":" + now.getSeconds().toString().padStart(2,'0') + "," + now.getMilliseconds().toString().padStart(3,'0');
	                     this.dato.push(locDato);
	                     this.klokke.push(locKlokke);
	                     this.resultat.push(rawvalue);
	                     this.bruker.push("System");
	                     this.command.push(0);
	                     this.statEnkelt.push("");
	                     this.statFlere.push("");
	             }
             }
	     }
	}
	function clearraw() {
        seenLines.clear();
		this.rawinput=[""];
		this.dato=[""];
		this.klokke=[""];
		this.resultat=[""];
		this.bruker=[""];
		this.system=[""];
		this.command=[""];
        this.statEnkelt=[""];
        this.statFlere=[""];
	}
	function readraw(pos) {
		if(pos>=0&&pos<this.rawinput.length){
			return this.rawinput[pos];
		} else return "";
	}
	function readbruker(pos) {
		if(pos>=0&&pos<this.bruker.length){
			return this.bruker[pos];
		} else return "";
	}
	function readsystem(pos) {
		if(pos>=0&&pos<this.system.length){
			return this.system[pos];
		} else return 0;
	}
	function readcommand(pos) {
		if(pos>=0&&pos<this.command.length){
			return this.command[pos];
		} else return 0;
	}
	function readStatEnkel(pos) {       
        if(pos>=0&&pos<this.statEnkelt.length){
            return this.statEnkelt[pos];
        } else return '';
	}
	function readStatFlere(pos) {
        if(pos>=0&&pos<this.statFlere.length){
            return this.statFlere[pos];
        } else return '';
	}
	function readresultat(pos) {
		if(pos>=0&&pos<this.resultat.length){
			return this.resultat[pos];
		} else return "";
	}
	function readfortunepoints() {
		var t=this.resultat.length-1;
		var lFP=-1;
		while(t>=0){
			if(this.readcommand(t)==1){
				var mySplitResult=this.readresultat(t).split(",");			// Data is seperated by comma
				lFP=mySplitResult[1];
				break;
			} else if(this.readcommand(t)==2){
				var mySplitResult=this.readresultat(t).split(",");			// Data is seperated by comma
				lFP=mySplitResult[4];
				break;
			}
			t--;
		}
		if(lFP!=-1) { this.FortunePoints=lFP; }
		return this.FortunePoints;
	}
	function writeraw(pos, value) {
		if (pos >= 0 && pos < this.rawinput.length) {
			this.rawinput[pos] = value;
            seenLines.clear();
            for (const line of this.rawinput) seenLines.set(line, true);
		}
	}
	function isError(pos) {
		var ErrorRes=false;
		if (pos >= 0 && pos < this.rawinput.length) {
			var endvalue=this.rawinput[pos];
			if(endvalue.indexOf(" = Syntax error #| # ")>-1) { ErrorRes=true; }
		}
		return ErrorRes;
	}
}
function TidsString2DateTime(TidStr) {
     var SplitDatoOgKlokke=TidStr.split(" ");
	 var dato1=SplitDatoOgKlokke[0];
	 var klokke1=SplitDatoOgKlokke[1];
	 var da=parseInt(dato1.substr(0,2));
	 var ma=parseInt(dato1.substr(3,2))-1;
	 var ar=parseInt(dato1.substr(6,4));
	 var ti=parseInt(klokke1.substr(0,2));
	 var mi=parseInt(klokke1.substr(3,2));
	 var se=parseInt(klokke1.substr(6,4));
	 var tu=parseInt(klokke1.substr(9,3));
	 var d = new Date(ar, ma, da, ti, mi, se, tu);
	 return d;
}
function encodeMyHtml(txt) {
     encodedHtml = txt;
     encodedHtml = encodedHtml.replaceAll(/</g,"&#60;");
     encodedHtml = encodedHtml.replaceAll(/>/g,"&#62;");
     encodedHtml = encodedHtml.replaceAll(/å/g,"&#229");
     encodedHtml = encodedHtml.replaceAll(/Å/g,"&#197;");
     encodedHtml = encodedHtml.replaceAll(/æ/g,"&#230;");
     encodedHtml = encodedHtml.replaceAll(/Æ/g,"&#198;");
     encodedHtml = encodedHtml.replaceAll(/ø/g,"&#248;");
     encodedHtml = encodedHtml.replaceAll(/Ø/g,"&#216;");
     encodedHtml = encodedHtml.replaceAll(/ä/g,"&#228;");
     encodedHtml = encodedHtml.replaceAll(/Ä/g,"&#196;");
     encodedHtml = encodedHtml.replaceAll(/ö/g,"&#246;");
     encodedHtml = encodedHtml.replaceAll(/Ö/g,"&#214;");
     return encodedHtml;
}
function decodeMyHtml(txt) {
     encodedHtml = txt;
     encodedHtml = encodedHtml.replaceAll(/</g,"&#60;");
     encodedHtml = encodedHtml.replaceAll(/>/g,"&#62;");
     encodedHtml = encodedHtml.replaceAll(/å/g,"&#229;");
     encodedHtml = encodedHtml.replaceAll(/Å/g,"&#197;");
     encodedHtml = encodedHtml.replaceAll(/æ/g,"&#230;");
     encodedHtml = encodedHtml.replaceAll(/Æ/g,"&#198;");
     encodedHtml = encodedHtml.replaceAll(/ø/g,"&#248;");
     encodedHtml = encodedHtml.replaceAll(/Ø/g,"&#216;");
     encodedHtml = encodedHtml.replaceAll(/ä/g,"&#228;");
     encodedHtml = encodedHtml.replaceAll(/Ä/g,"&#196;");
     encodedHtml = encodedHtml.replaceAll(/ö/g,"&#246;");
     encodedHtml = encodedHtml.replaceAll(/Ö/g,"&#214;");
     return encodedHtml;
}
function printraw(dice) {
    SetInnerHTML("ext","")
	for(t=1;t<dice.lengthraw();t++){
             tmpstr=dice.readraw(t);
             nytmpstr=tmpstr.replace(/\+/g," +");
             tmpstr=nytmpstr.replace(/\-/g," -");
             tmpstr=tmpstr.replace(/\,/g,", ");
        SetInnerHTML("ext",tmpstr+"<BR>"+LesInnerHTML("ext"));
	}
}
function SettRull(value) {
    SettRullRP(value);
}
function SettRullRP(value) {
	if (LesEnableInput("terning")==true) {
        if(Les('system')==5){                  // B5
            SettTarget('');                    // Clicking på lenke, target er ukjent.
        }
	    value=value.replace(/\\j/g,"\"");
		value=value.replace(/\\a/g,"\'");
		SetInput("terning", value);
		RPrull();
		SettDice('');
	} else alert("Kun et oppslag av gangen, så vent litt...");
	return false;
}
function zeroPad(num,count) {
	var numZeropad = num + '';
	while(numZeropad.length < count) {
		numZeropad = "0" + numZeropad;
	}
	return numZeropad;
}
function MakeSmillyQoute(par) {
    var InQoutes1=false;
    var InQoutes2=false;
    var t;
    var TmpVal='';
    var TmpChr;
    var Qoute='';

    for(t=0;t<par.length;t++){
        TmpChr=par[t];
        if((InQoutes1==false)&&(InQoutes2==false)){
            TmpVal+=TmpChr;
            if(TmpChr=='\'') { InQoutes1=true; TmpChr='';
            } else if(TmpChr=='\"') { InQoutes2=true; TmpChr=''; }
        }

        if((InQoutes1)||(InQoutes2)){
            Qoute+=TmpChr;
            if((TmpChr=='\'')||(TmpChr=='\"')) {
                InQoutes1=false;
                InQoutes2=false;
                TmpVal+=MakeSmilly(Qoute);
                Qoute='';
            }
        }
    }
    return TmpVal;
}
function MakeSmilly(str) {
/*    const regex = /(?:(?:https?|ftp|file):\/\/|www\.|ftp\.)(?:\([-A-Z0-9+&@#\/%=~_|$?!:,.]*\)|[-A-Z0-9+&@#\/%=~_|$?!:,.])*(?:\([-A-Z0-9+&@#\/%=~_|$?!:,.]*\)|[A-Z0-9+&@#\/%=~_|$])/gmi;
    var sp=str.split(regex);
    var ma=str.match(regex);
    if(!sp) sp=[];
    if(!ma) ma=[];
    var tx='';
    for(c=0;(c<sp.length)||(c<ma. rlength);c++) {
        if(c<sp.length) tx+=MakeSmilly2(sp[c]);
        if(c<ma.length) tx+=ma[c]; 
    }*/
    return str;//tx;
}
function MakeSmilly2(smilify) {

	return smilify;
}
function bling(command,value,lsys,idx,dice) {
//Cleans up output for the dice object.
	 var tmpcoute;
	 var systemers=new Array("Generelt","D6","GURPS","Mutant","TL","B5","WoD","WoDv2","loop",'m0','labyrinth','ss');
	 var sysbilde=new Array("generelt_bak.gif","d6_bak.gif","gurps_bak.gif","mutant_bak.gif","tl_bak.gif","b5_bak.gif","wod_bak.gif","wod_bak.gif","loop_bak.gif",'m0_bak.gif','labyrinth_bak.gif','ss_bak.gif');
	 if(command==0) {		// Dice
		 switch(lsys){
		 	case '1':
	             value=value.replace(/Impail!/g,"<FONT COLOR=GREEN><B>Impail!</B></FONT>");
	             value=value.replace(/Fummel!/g,"<FONT COLOR=RED><B>Fummel!</B></FONT>");

				 var startslice = value.search(/=\s\-?\d+[^=A-z0-9]/);
				 if(startslice>-1){
				 	var lastparantes = value.search(/\(NESTEN.+\)|<FONT COLOR=GREEN><B>Impail!|<FONT COLOR=RED><B>Fummel!/);
					if(lastparantes>startslice){
						value = value.substring(0,startslice+2)+"<B>"+value.substring(startslice+2,lastparantes-1)+"</B>"+value.substring(lastparantes-1,value.length);
					} else value = value.substring(0,startslice+2)+"<B>"+value.substring(startslice+2,value.length)+"</B>";
				 }
				 break;
			case '2':
	             value=value.replace(/Impail!/g,"<FONT COLOR=GREEN><B>Impail!</B></FONT>");
	             value=value.replace(/Fummel!/g,"<FONT COLOR=RED><B>Fummel!</B></FONT>");

				 var startslice = value.search(/=\s\-?\d+[^=A-z0-9]/);
				 if(startslice>-1){
				 	var lastparantes = value.search(/\(Fummel om FV er|\(Impail om FV er/);
					if(lastparantes>startslice){
						value = value.substring(0,startslice+2)+"<B>"+value.substring(startslice+2,lastparantes-1)+"</B>"+value.substring(lastparantes-1,value.length);
					} else value = value.substring(0,startslice+2)+"<B>"+value.substring(startslice+2,value.length)+"</B>";
				 }
				 break;
			case '3':
	             value=value.replace(/Impail!/g,"<FONT COLOR=GREEN><B>Impail!</B></FONT>");
	             value=value.replace(/Fummel!/g,"<FONT COLOR=RED><B>Fummel!</B></FONT>");

				 var startslice = value.search(/=\s\-?\d+[^=A-z0-9]/);
				 if (startslice<1){
				 	startslice = value.search(/=/)-1;
				 }
				 if(startslice>-1){
				 	var lastparantes = value.search(/\(Fummel om FV er|\(Impail om FV er/);
					if(lastparantes>startslice){
						value = value.substring(0,startslice+2)+"<B>"+value.substring(startslice+2,lastparantes)+"</B>"+value.substring(lastparantes,value.length);
					} else value = value.substring(0,startslice+2)+"<B>"+value.substring(startslice+2,value.length)+"</B>";
				 }
				 break;
	     }
		 Style[idx] = ["red","black","black","white","",sysbilde[lsys],"right","","Impact","cursive","center","",3,5,250,125,5,20,10,0,idx,1,80,"complex","gray"];
		 var dicetime = dice.lesdiftid(idx);
		 var tmpstr=zeroPad(dicetime.getHours(),2)+":"+zeroPad(dicetime.getMinutes(),2)+":"+zeroPad(dicetime.getSeconds(),2);
		 var tmpyear = dicetime.getYear()+" ";
	     var tmpstr2=dicetime.getDate()+"/"+dicetime.getMonth()+"-"+tmpyear.substring(1,3);
		 switch(lsys){
		 	case '1':
	     		Text[idx]=[systemers[lsys],"<CENTER>"+dice.readbruker(idx)+"</CENTER><CENTER><B>tid:</B>"+tmpstr+"</CENTER><CENTER><B>Dato:</B>"+tmpstr2+"</CENTER>"];
				break;
		 	case '2':
		 	case '3':
			case '8':
			case '9':
	     		Text[idx]=[systemers[lsys],"<DIV ALIGN=RIGHT>"+dice.readbruker(idx)+"</DIV><CENTER><B>tid:</B>"+tmpstr+"</CENTER><CENTER><B>Dato:</B>"+tmpstr2+"</CENTER>"];
				break;
			default:
	     		Text[idx]=[systemers[lsys],"<CENTER>"+dice.readbruker(idx)+"</CENTER><CENTER><B>tid:</B>"+tmpstr+"</CENTER><CENTER><B>Dato:</B>"+tmpstr2+"</CENTER>"];
				break;
		 }

		 const regex = /(=)(?=(?:[^"]|"[^"]*")*$)/;
		 var tmpstr_end=value.split(regex);
		 var tmpstr=tmpstr_end[0];
		 tmpstr_end=tmpstr_end.slice(1).join('');
		 if (tmpstr.length > 0) {
		    tmpcoute=tmpstr.replace(/"/g,"\\\\j");
			tmpcoute=tmpcoute.replace(/\'/g,"\\\\a");
			tmpstr=MakeHTTPQoute(tmpstr);
			tmpstr=MakeSmillyQoute(tmpstr);
		    tmpcoute=tmpcoute.replace(/ +\+/g,"+");
		    tmpcoute=tmpcoute.replace(/ +\-/g,"-");
		    tmpcoute=tmpcoute.replace(/ +\,/g,",");

		    tmpcoute=tmpcoute.replace(/\+/g," +");
		    tmpcoute=tmpcoute.replace(/\-/g," -");
		    tmpcoute=tmpcoute.replace(/\,/g,", ");
			if(dice.isError(idx)) {
				var RullType="SettDice('"+tmpcoute+"');"
				LastErrorText=tmpcoute;
			} else {
				var RullType="SettRullRP('"+tmpcoute+"');"
			}
            if(navigator.appVersion.indexOf("Android")!=-1){
				value = "<A HREF=\"\" OnClick=\"javascript:"+RullType+"return false;\">"+tmpstr+"</A>"+tmpstr_end;
            } else {
				value = "<A HREF=\"\" OnMouseOver=\"javascript:stm(Text["+idx+"],Style["+idx+"])\" OnMouseOut=\"javascript:htm()\" OnClick=\"javascript:"+RullType+"return false;\">"+tmpstr+"</A>"+tmpstr_end;
			}
		 }
	 } else if(command==1) {		// Results for FP_Sett, the server has sett a new value for the players FPs
		 var ValueSplitt=value.split(",");		// The FP_sett comman is seperated by commas FP_sett,10,100,10 (command,new FP value, Old FP value, new FP value
		 if(ValueSplitt[0]=='FP_sett'){

			 Style[idx] = ["red","black","black","white","",sysbilde[5],"right","","Impact","cursive","center","",3,5,250,125,5,20,10,0,idx,1,80,"complex","gray"];

			 var FPdiff=Math.abs(ValueSplitt[2]-ValueSplitt[1]);
             if(navigator.appVersion.indexOf("Android")!=-1){
                var pretmp = "<b  OnClick=\"return false \">";
             } else {
			     var pretmp = "<b OnMouseOver=\"javascript:stm(Text[" + idx + "],Style[" + idx + "])\" OnMouseOut=\"javascript:htm()\" OnClick=\"return false \">";
			 }
			 var psttmp = "</b>";
			 if((FPdiff<3)&&(FPdiff!=0)) {
				 if(FPdiff==1) {
					 value=pretmp+(ValueSplitt[1]-ValueSplitt[2]) +' Fortune Point!'+psttmp;
				 } else {
					 value=pretmp+(ValueSplitt[1]-ValueSplitt[2]) +' Fortune Points!'+psttmp;
				 }
			 } else {
				 value=pretmp+'SL har resatt Fortune Points fra '+ValueSplitt[2] +' til '+ValueSplitt[1]+'.'+psttmp;
			 }
			 var dicetime = dice.lesdiftid(idx);
			 var tmpstr=zeroPad(dicetime.getHours(),2)+":"+zeroPad(dicetime.getMinutes(),2)+":"+zeroPad(dicetime.getSeconds(),2);
			 var tmpyear = dicetime.getYear()+" ";
			 var tmpstr2=dicetime.getDate()+"/"+dicetime.getMonth()+"-"+tmpyear.substring(1,3);
			 Text[idx]=[systemers[lsys],"<CENTER>"+dice.readbruker(idx)+"</CENTER><CENTER><B>tid:</B>"+tmpstr+"</CENTER><CENTER><B>Dato:</B>"+tmpstr2+"</CENTER>"];
		 }
	  } else if(command==2) {		// The User has used FPs
			 var ValueSplitt=value.split(",");		// The FP_sett comman is seperated by commas FP_sett,10,100,10 (command,new FP value, Old FP value, new FP value
			 if(ValueSplitt[0]=='FP_use'){

				 Style[idx] = ["red","black","black","white","",sysbilde[5],"right","","Impact","cursive","center","",3,5,250,125,5,20,10,0,idx,1,80,"complex","gray"];

				 var FPdiff=ValueSplitt[2];
                 if(navigator.appVersion.indexOf("Android")!=-1){
                    var pretmp = "<A HREF=\"\" OnClick=\"javascript:UseFP2('" + ValueSplitt[1] + "');return false \">";
                 } else {
				    var pretmp = "<A HREF=\"\" OnMouseOver=\"javascript:stm(Text[" + idx + "],Style[" + idx + "])\" OnMouseOut=\"javascript:htm()\" OnClick=\"javascript:UseFP2('" + ValueSplitt[1] + "');return false \">";
				 }
				 var psttmp = "</A>";
				 var tmpstr3=ValueSplitt[1];
				 switch(tmpstr3){
				 	case '1': value=pretmp+'Kjøpt fortune terning -2FP ('+ValueSplitt[4]+')'+psttmp;
				 			break;
				 	case '2': value=pretmp+'Skade redusert til 13 -2FP ('+ValueSplitt[4]+')'+psttmp;
				 			break;
				 	case '3': value=pretmp+'Ignorert manglende spesialsiering -1FP ('+ValueSplitt[4]+')'+psttmp;
				 			break;
				 	case '4': value=pretmp+'Du var toast og så var du ikke det lengre -'+ValueSplitt[3]+'FP ('+ValueSplitt[4]+')'+psttmp;
				 			break;
				 	case '5': value=pretmp+'Ignorert xenorelations -1FP ('+ValueSplitt[4]+')'+psttmp;
				 }
				 var dicetime = dice.lesdiftid(idx);
				 var tmpstr=zeroPad(dicetime.getHours(),2)+":"+zeroPad(dicetime.getMinutes(),2)+":"+zeroPad(dicetime.getSeconds(),2);
				 var tmpyear = dicetime.getYear()+" ";
				 var tmpstr2=dicetime.getDate()+"/"+dicetime.getMonth()+"-"+tmpyear.substring(1,3);
				 Text[idx]=[systemers[lsys],"<CENTER>"+dice.readbruker(idx)+"</CENTER><CENTER><B>tid:</B>"+tmpstr+"</CENTER><CENTER><B>Dato:</B>"+tmpstr2+"</CENTER>"];
			 }
	 } else if(command==3){ 		// Write
		var ValueSplitt=value.split(",");		// The FP_sett comman is seperated by commas FP_sett,10,100,10 (command,new FP value, Old FP value, new FP value
		if(ValueSplitt[0]=='WRITE'){
             var v3=ValueSplitt[3];
             var comsub1=v3.match(new RegExp("(?<=^__)(pc|html|css|all|js)", ""));
             var comsub2=v3.match(new RegExp("(?<=__)(pc|html|css|all|js)$", ""));
             var subdata=v3.match(new RegExp("(?<=^__pc|^__html|^__css|^__all|^__js).*(?=__pc$|__html$|__css$|__all$|__js$)", ""));
             //(?<=^__)(pc|html|css|all|js) front
             //(?<=__)(pc|html|css|all|js)$ end
			 //(?<=^__pc|^__html|^__css|^__all|^__js).*(?=__pc$|__html$|__css$|__all$|__js$) midt
             if(Array.isArray(comsub1)) comsub1=comsub1[0];
             if(Array.isArray(comsub2)) comsub2=comsub2[0];
             if(Array.isArray(subdata)) subdata=subdata[0];
             try {
                var tmp=LZString.decompressFromEncodedURIComponent(subdata);
                subdata=tmp;                 
             } catch (error) {
                 alert('error:'+error);
             }
             if((comsub1==comsub2)&&((comsub1=='js')||(comsub1=='all')||(comsub1=='pc')||(comsub1=='css')||(comsub1=='html'))) {
             } else comsub1='';
             Style[idx] = ["red","black","black","white","",sysbilde[lsys],"right","","Impact","cursive","center","",3,5,250,125,5,20,10,0,idx,1,80,"complex","gray"];

			 var to=ValueSplitt[1];
			 to=to.replace(/\\c/g,"\,");
			 to=to.replace(/\\o/g,"\&");
			 to=to.replace(/\\h/g,"#");
			 to=to.replace(/\\p/g,"+");
			 to=to.replace(/\\l/g,"<");
			 var from=ValueSplitt[2];
         if(navigator.appVersion.indexOf("Android")!=-1){
				var pretmp = "<b OnClick=\"return false \">";
         } else {
				var pretmp = "<b OnMouseOver=\"javascript:stm(Text[" + idx + "],Style[" + idx + "])\" OnMouseOut=\"javascript:htm()\" OnClick=\"return false \">";
         }
			 var psttmp = "</b>";
			 var tmpstr3=ValueSplitt[1];
			 tmpstr3=tmpstr3.replace(/\\c/g,"\,");
			 tmpstr3=tmpstr3.replace(/\\o/g,"\&");
			 tmpstr3=tmpstr3.replace(/\\h/g,"#");
			 tmpstr3=tmpstr3.replace(/\\p/g,"+");
			 tmpstr3=tmpstr3.replace(/\\l/g,"<");
			 var dicetime = dice.lesdiftid(idx);
			 var tmpstr=zeroPad(dicetime.getHours(),2)+":"+zeroPad(dicetime.getMinutes(),2)+":"+zeroPad(dicetime.getSeconds(),2);
			 var tmpyear = dicetime.getYear()+" ";
			 var tmpstr2=dicetime.getDate()+"/"+dicetime.getMonth()+"-"+tmpyear.substring(1,3);
			 Text[idx]=[systemers[lsys],"<CENTER>"+dice.readbruker(idx)+"</CENTER><CENTER><B>tid:</B>"+tmpstr+"</CENTER><CENTER><B>Dato:</B>"+tmpstr2+"</CENTER>"];
			 var smilify=ValueSplitt[3];
			 smilify=MakeHTTP(smilify);
			 smilify=smilify.replace(/\\c/g,"\,");
			 smilify=smilify.replace(/\\o/g,"\&");
			 smilify=smilify.replace(/\\h/g,"#");
			 smilify=smilify.replace(/\\p/g,"+");
			 smilify=smilify.replace(/\\l/g,"<");
			 smilify=MakeSmilly(smilify);

             if((smilify.indexOf("B5_HitLocAimPointReset:")==0)){
                var splitt1=smilify.split(":");
                var tmpsplitstr=splitt1[1];
                var splitt2=tmpsplitstr.split(",");
                smilify="<a href=\"\" OnClick=\"javascript:b5_settpoint("+splitt2[3]+","+splitt2[4]+","+splitt2[5]+","+splitt2[6]+",0);return false;\">"+smilify+"</a>";
             }
			 var modto=MyTrim(ValueSplitt[1]);
			 if(modto.indexOf('\'')>-1) {
				modto=modto.replace(/\'/g,"\'");
				modto=modto.replace(/'/g,"\\\'");
			 } else {
				modto='\''+modto+'\'';
			 }
	  	     modto=modto.replace(/\\c/g,"\,");
             if(comsub1!='') {
                var trans={ pc:'token', all:'all', css:'css', js:'script', html:'html' };
                value=pretmp+"<a href=\"\" OnClick=\"javascript:SettDice('write \\\'"+MyTrim(from)+"\\\' ');return false;\">"+from+"</a>"+'>'+"<a href=\"\" OnClick=\"javascript:SettDice('write "+modto+" ' );return false;\">"+to+"</a>"+psttmp+'<b><i>:'+trans[comsub1]+"</i></b> <a href=\"\" OnClick=\"javascript:TokenView("+idx+");return false;\">[view]</a> <a href=\"\" OnClick=\"javascript:TokenLoad("+idx+");return false;\">[load]</a>";
             } else {
                value=pretmp+"<a href=\"\" OnClick=\"javascript:SettDice('write \\\'"+MyTrim(from)+"\\\' ');return false;\">"+from+"</a>"+'>'+"<a href=\"\" OnClick=\"javascript:SettDice('write "+modto+" ' );return false;\">"+to+"</a>"+psttmp+'<b>:'+smilify+"</b>";
             }
		}
	} else if(command==4) {		// The User has used Pull
        var ValueSplitt=value.split(",");		// The Pull comman is seperated by commas Pull,Bob,init,1,6 (command,user,name of deck,number of values to get, values gotten seperated by ,
        if(ValueSplitt[0]=='PULL'){
            Style[idx] = ["red","black","black","white","",sysbilde[lsys],"right","","Impact","cursive","center","",3,5,250,125,5,20,10,0,idx,1,80,"complex","gray"];
            
            var deckName=ValueSplitt[2];
            var deckCnt=ValueSplitt[3];
            var deckValues='';
            var t;
            for(t=4;t<ValueSplitt.length;t++){
                deckValues+=ValueSplitt[t];
                if(t<(ValueSplitt.length-1)){ deckValues+=','; }
            }
            
            if(navigator.appVersion.indexOf("Android")!=-1){
               var pretmp = "<b OnClick=\"return false \">";
            } else {			 
               var pretmp = "<b OnMouseOver=\"javascript:stm(Text[" + idx + "],Style[" + idx + "])\" OnMouseOut=\"javascript:htm()\" OnClick=\"return false \">";
            }

            if(dice.isError(idx)) {
				var RullType="SettDice('pull "+deckName+" "+deckCnt+"');"
				LastErrorText=tmpcoute;
			} else {
				var RullType="SettRull('pull "+deckName+" "+deckCnt+"');"
			}

            var psttmp = "</b>";
            value=pretmp+'<A HREF=\"\" OnClick=\"javascript:'+RullType+'return false;">Pull '+deckName+' '+deckCnt+'</A>= '+deckValues+psttmp;
            var dicetime = dice.lesdiftid(idx);
            var tmpstr=zeroPad(dicetime.getHours(),2)+":"+zeroPad(dicetime.getMinutes(),2)+":"+zeroPad(dicetime.getSeconds(),2);
            var tmpyear = dicetime.getYear()+" ";
            var tmpstr2=dicetime.getDate()+"/"+dicetime.getMonth()+"-"+tmpyear.substring(1,3);
            Text[idx]=[systemers[lsys],"<CENTER>"+dice.readbruker(idx)+"</CENTER><CENTER><B>tid:</B>"+tmpstr+"</CENTER><CENTER><B>Dato:</B>"+tmpstr2+"</CENTER>"];
        }
     } else if(command==5) {		// The User has used retrun
        var ValueSplitt=value.split(",");		// The Pull comman is seperated by commas Pull,Bob,init,1,6 (command,user,name of deck,number of values to get, values gotten seperated by ,
        if(ValueSplitt[0]=='PUSH'){
            Style[idx] = ["red","black","black","white","",sysbilde[lsys],"right","","Impact","cursive","center","",3,5,250,125,5,20,10,0,idx,1,80,"complex","gray"];
            
            var deckName=ValueSplitt[2];
            var deckCnt=ValueSplitt[3];
            var deckValues='';
            var t;
            for(t=3;t<ValueSplitt.length;t++){
                deckValues+=ValueSplitt[t];
                if(t<(ValueSplitt.length-1)){ deckValues+=' '; }
            }
            
            if(navigator.appVersion.indexOf("Android")!=-1){
                var pretmp = "<b OnClick=\"return false \">";
            } else {			 
                var pretmp = "<b OnMouseOver=\"javascript:stm(Text[" + idx + "],Style[" + idx + "])\" OnMouseOut=\"javascript:htm()\" OnClick=\"return false \">";
            }

            if(dice.isError(idx)) {
                var RullType="SettDice('return "+deckName+" "+deckValues+"');"
                LastErrorText=tmpcoute;
            } else {
                var RullType="SettRull('return "+deckName+" "+deckValues+"');"
            }

            var psttmp = "</b>";
            value=pretmp+'<A HREF=\"\" OnClick=\"javascript:'+RullType+'return false;">Return '+deckName+' '+deckValues+'</A'+psttmp;
            var dicetime = dice.lesdiftid(idx);
            var tmpstr=zeroPad(dicetime.getHours(),2)+":"+zeroPad(dicetime.getMinutes(),2)+":"+zeroPad(dicetime.getSeconds(),2);
            var tmpyear = dicetime.getYear()+" ";
            var tmpstr2=dicetime.getDate()+"/"+dicetime.getMonth()+"-"+tmpyear.substring(1,3);
            Text[idx]=[systemers[lsys],"<CENTER>"+dice.readbruker(idx)+"</CENTER><CENTER><B>tid:</B>"+tmpstr+"</CENTER><CENTER><B>Dato:</B>"+tmpstr2+"</CENTER>"];
        }   
     } else if(command==6) {		// The User has used SWITCH
        var ValueSplitt=value.split(",");		// The SWITCH comman is seperated by commas Pull,Bob,init,1,6 (command,user,name of deck,number of values to get, values gotten seperated by ,
        if(ValueSplitt[0]=='SWITCH'){
            Style[idx] = ["red","black","black","white","",sysbilde[lsys],"right","","Impact","cursive","center","",3,5,250,125,5,20,10,0,idx,1,80,"complex","gray"];
            
            var deckName=ValueSplitt[2];
            var deckV1=ValueSplitt[3];
            var deckV2=ValueSplitt[4];
            
            if(navigator.appVersion.indexOf("Android")!=-1){
                var pretmp = "<b OnClick=\"return false \">";
            } else {			 
                var pretmp = "<b OnMouseOver=\"javascript:stm(Text[" + idx + "],Style[" + idx + "])\" OnMouseOut=\"javascript:htm()\" OnClick=\"return false \">";
            }

            if(dice.isError(idx)) {
                var RullType="SettDice('swap "+deckName+" "+deckV1+" "+deckV2+"');"
                LastErrorText=tmpcoute;
            } else {
                var RullType="SettRullSL('swap "+deckName+" "+deckV1+" "+deckV2+"');"
            }

            var psttmp = "</b>";
            value=pretmp+'<A HREF=\"\" OnClick=\"javascript:'+RullType+'return false;">Swap '+deckName+' '+deckV1+' '+deckV2+'</A>'+psttmp;
            var dicetime = dice.lesdiftid(idx);
            var tmpstr=zeroPad(dicetime.getHours(),2)+":"+zeroPad(dicetime.getMinutes(),2)+":"+zeroPad(dicetime.getSeconds(),2);
            var tmpyear = dicetime.getYear()+" ";
            var tmpstr2=dicetime.getDate()+"/"+dicetime.getMonth()+"-"+tmpyear.substring(1,3);
            Text[idx]=[systemers[lsys],"<CENTER>"+dice.readbruker(idx)+"</CENTER><CENTER><B>tid:</B>"+tmpstr+"</CENTER><CENTER><B>Dato:</B>"+tmpstr2+"</CENTER>"];
        }   
     }
   return value;
}
function TokenView(idx) {
    try {
        var ValueSplitt=idice.readresultat(idx).split(",");		// The FP_sett comman is seperated by commas FP_sett,10,100,10 (command,new FP value, Old FP value, new FP value
        var v3=ValueSplitt[3];
        var comsub1=v3.match(new RegExp("(?<=^__)(pc|html|css|all|js)", ""));
        var subdata=v3.match(new RegExp("(?<=^__pc|^__html|^__css|^__all|^__js).*(?=__pc$|__html$|__css$|__all$|__js$)", ""));
        if(Array.isArray(comsub1)) comsub1=comsub1[0];
        if(Array.isArray(subdata)) subdata=subdata[0]; 
        subdata=LZString.decompressFromEncodedURIComponent(subdata);
//        console.log(subdata);
//        subdata=subdata.replace(new RegExp("^[\"']|[\"']$","gm"), '');
        subdata=subdata.replace(/\\c/g,"\,");
        var trans={ pc:'token', all:'all', css:'css', js:'script', html:'html' };
        if(mdvcversion) {
            document.body.innerHTML='<a href='+window.location.href+'>back</a><plaintext>'+subdata;
            document.head.innerText='';
        } else {
            var win = window.open("", "Title", "toolbar=no,location=no,directories=no,status=no,menubar=no,scrollbars=yes,resizable=yes,width=780,height=200,top="+(screen.height-400)+",left="+(screen.width-840));
            win.document.body.innerHTML = '<plaintext>'+ subdata;
            win.document.title=trans[comsub1];
        }
    } catch (error) {
        alert('error:'+error);
    }
}
function TokenLoad(idx) {
    try {
        var ValueSplitt=idice.readresultat(idx).split(",");		// The FP_sett comman is seperated by commas FP_sett,10,100,10 (command,new FP value, Old FP value, new FP value
        var v3=ValueSplitt[3];
        var comsub1=v3.match(new RegExp("(?<=^__)(pc|html|css|all|js)", ""));
        var subdata=v3.match(new RegExp("(?<=^__pc|^__html|^__css|^__all|^__js).*(?=__pc$|__html$|__css$|__all$|__js$)", ""));
        if(Array.isArray(comsub1)) comsub1=comsub1[0];
        if(Array.isArray(subdata)) subdata=subdata[0]; 
        subdata=LZString.decompressFromEncodedURIComponent(subdata);
//        subdata=subdata.replace(new RegExp("^[\"']|[\"']$","gm"), '');
        subdata=subdata.replace(/\\c/g,"\,");
        var trans={ pc:'.token', all:'.txt', css:'.css', js:'.js', html:'.html' };
        var add=(trans[comsub1]=='.token');
        //add=false;
        gsubdata=subdata;
        gtype=trans[comsub1];
        gadd=add;
        loadtokenTimer=setTimeout("Save_Token_Edit(gsubdata,gtype,gadd);location.reload();",500);

    } catch (error) {
        alert('error:'+error);
    }
}
function MakeHTTPQoute(par){
    var InQoutes1=false;
    var InQoutes2=false;
    var t;
    var TmpVal='';
    var TmpChr;
    var Qoute='';

    for(t=0;t<par.length;t++){
        TmpChr=par[t];
        if((InQoutes1==false)&&(InQoutes2==false)){
            TmpVal+=TmpChr;
            if(TmpChr=='\'') { InQoutes1=true; TmpChr='';
            } else if(TmpChr=='\"') { InQoutes2=true; TmpChr=''; }
        }

        if((InQoutes1)||(InQoutes2)){
            Qoute+=TmpChr;
            if((TmpChr=='\'')||(TmpChr=='\"')) {
                InQoutes1=false;
                InQoutes2=false;

                TmpVal+=MakeHTTP(Qoute);
                Qoute='';
            }
        }
    }
    return TmpVal;
}
function MakeHTTP(HTTP){
    if((HTTP!='')&&(HTTP!=undefined)&&(HTTP!=null)){
        var t;
        var l;
        var TmpStr;
        var TmpArray3=HTTP.split(" ");
        var TmpArray2=new Array();
        var TmpArray1=new Array();

        TmpArray1=[];
        for(t=0;t<TmpArray3.length;t++){
           TmpStr=TmpArray3[t];
           TmpArray2=TmpStr.split(')');
           for(l=0;l<TmpArray2.length;l++){
               TmpArray1.push(TmpArray2[l]);
           }
        }

        for(t=0;t<TmpArray1.length;t++){
           TmpStr=TmpArray1[t];
           TmpArray2=TmpStr.split('(');
           for(l=0;l<TmpArray2.length;l++){
               TmpArray3.push(TmpArray2[l]);
           }
        }

        var n=new Array();
        for(t=0;t<TmpArray3.length;t++){
           TmpStr=TmpArray3[t];
           if(TmpStr.toLowerCase()=="localhost") if(n.indexOf(TmpStr)==-1){n.push(TmpStr);}
           var TmpArray1=TmpStr.match(/^((([hH][tT][tT][pP][sS]?|[fF][tT][pP])\:\/\/)?([Ll][Oo][Cc][Aa][Ll][Hh][Oo][Ss][Tt])?([\w\.\-]+(\:[\w\.\&%\$\-]+)*@)?((([^\s\(\)\<\>\\\"\.\[\]\,@;:]+)(\.[^\s\(\)\<\>\\\"\.\[\]\,@;:]+)*(\.[a-zA-Z]{2,4}))|((([01]?\d{1,2}|2[0-4]\d|25[0-5])\.){3}([01]?\d{1,2}|2[0-4]\d|25[0-5])))(\b\:(6553[0-5]|655[0-2]\d|65[0-4]\d{2}|6[0-4]\d{3}|[1-5]\d{4}|[1-9]\d{0,3}|0)\b)?((\/[^\/][\w\.\,\?\'\\\/\+&%\$#\=~_\-@]*)*[^\.\,\?\"\'\(\)\[\]!;<>{}\s\x7F-\xFF])?)$/g);
           if((TmpArray1!=undefined)&&(TmpArray1!=null)){
               for(l=0;l<TmpArray1.length;l++){
                  TmpStr=TmpArray1[l];
                  if(n.indexOf(TmpStr)==-1){n.push(TmpStr);}
               }
           }else{//
                var TmpArray1=TmpStr.match(/^((ht|f)tp(s?)\:\/\/)?(([a-zA-Z0-9\-\._]+(\.[a-zA-Z0-9\-\._]+)+)|localhost)([^a-z\n\r\t]+)(\/?)([a-zA-Z0-9\-\.\?\,\'\/\\\+&amp;%\$#_]*)?([\d\w\.\/\%\+\-\=\&amp;\?\:\\\&quot;\'\,\|\~\;]*)$/g);
                if((TmpArray1!=undefined)&&(TmpArray1!=null)){
                    var prikk3punkt;
                    for(l=0;l<TmpArray1.length;l++){
                       TmpStr=TmpArray1[l];
                       if(n.indexOf(TmpStr)==-1){
                           prikk3punkt=TmpStr.indexOf("...");
                           var dottarr=TmpStr.match(/[a-zA-Z0-9]\.[a-zA-Z0-9]/g);
                           if((prikk3punkt==-1)||(dottarr!=null)){
                                n.push(TmpStr);
                           }
                       }
                    }
                } else{//
                    var TmpArray1=TmpStr.match(/(((ht|f)tp(s?)\:\/\/)?(localhost))$/g);
                    if((TmpArray1!=undefined)&&(TmpArray1!=null)){
                        for(l=0;l<TmpArray1.length;l++){
                           TmpStr=TmpArray1[l];
                           if(n.indexOf(TmpStr)==-1){n.push(TmpStr);}
                        }
                    }
               }
           }
        }
        if((n!=undefined)&&(n!=null)){
           var uarr=new Array();
           for(t=0;t<n.length;t++){
               if(uarr.indexOf(n[t])==-1){uarr.push(n[t]);}
           }
           var n=HTTP.match(/^(((h|H)(t|T))(t|T)(p|P)((s|S)?)\:\/\/)?((www|WWW)+\.)+(([0-9]{1,3}){3}[0-9]{1,3}\.|([\w!~*'()-]+\.)*([\w^-][\w-]{0,61})?[\w]\.[a-z]{2,6})(:[0-9]{1,4})?((\/*)|(\/+[\w!~*'().;?:@&=+$,%#-]+)+\/*)$/g);
           if((n!=undefined)&&(n!=null)){
               for(t=0;t<n.length;t++){
                   if(uarr.indexOf(n[t])==-1){uarr.push(n[t]);}
               }
           }

       /*    if((n!=undefined)&&(n!=null)){
               for(t=0;t<n.length;t++){
                   if(uarr.indexOf(n[t])==-1){uarr.push(n[t]);}
               }
           }*/

           if((n!=undefined)&&(n!=null)){
               for(t=0;t<n.length;t++){
                   TmpStr=n[t];
                   if(TmpStr.toLowerCase()=="localhost") if(uarr.indexOf(TmpStr)==-1){uarr.push(TmpStr);}
               }
           }

           var finder;
           for(t=0;t<uarr.length;t++){
               TmpStr=MyTrim(uarr[t]);
               TmpStr=TmpStr.replace(/\"/g,'');
               if((TmpStr.includes('http://'))||(TmpStr.includes('https://'))||(TmpStr.includes('ftp://'))||(TmpStr.includes('file://')))
                   HTTP=HTTP.replace(uarr[t],"<a href="+TmpStr+">"+uarr[t]+"</a>");
                else
                   HTTP=HTTP.replace(uarr[t],"<a href=http://"+TmpStr+">"+uarr[t]+"</a>");
           }
        }
    }
    return HTTP;
}
function SettDice(text) {
	Set("terning",text);
}
function SettTarget(text) {
    Set("target",text);
}
function SettNavn(text) {
    Set('navn',Login2Unicode(text));
}
function Login2Unicode(txt) {
	const a=[' '     , '"'     , '#'     , '%'     , '&'     , "'"     , '\\+'   , ','     , '<'     , '>'];
	const b=['\u2004', '\u201D', '\uFF03', '\uFF05', '\uFF06', '\u2032', '\uFF0B', '\u201A', '\uFF1C', '\uFF1E'];
	for (let i = 0; i < a.length; i++) {
		var regex = new RegExp(a[i], 'g');
		txt=txt.replace(regex,b[i]);
	}
	return txt;
}
function printlastcommand() {
	var tmpres="";
	var tmptime;
	var tmpstr2="";
	var tmpstr = new Array();
	var tmparr = new Array();
	var t;
	var l;
	var poshttp;
	if(TmpText.length>0){
	   return TmpText;
	}
    if(Cards.length>0){
        tmpres='';
        for(t=1;t<Cards.length;t++){
            tmpres+=Cards[t]+'<BR>';
        }
        resetlastcommand();
    }
	if(Users.length>0){
		tmpres+="<Table border=1>";
		for(t=0;t<Users.length;t++){
			tmpstr=Users[t].split(",");
			tmpres+="<tr>";
			for(l=0;l<tmpstr.length;l++){
				if(l==0) {
					tmpres+="<td><a href=\"\" OnClick=\"javascript:SettDice('write \\\'"+MyTrim(tmpstr[l].replace(/\\c/g,"\,"))+"\\\' ');return false;\">"+tmpstr[l].replace(/\\c/g,"\,")+"</a></td>";
				} else if(l==1) {
					if(tmpstr[l]>100000) {
						tmpres+="<td>ubrukt</td>";
					} else {
						if(tmpstr[l]>(60*60*24)) {
							tmptime=Math.round(100*tmpstr[l]/(60*60*24*2))/100+"d";
						} else if(tmpstr[l]>(60*60*2)) {
							tmptime=Math.round(100*tmpstr[l]/(60*60*2))/100+"t";
						} else if(tmpstr[l]>(60*2)) {
							tmptime=Math.round(100*tmpstr[l]/60)/100+"m";
						} else tmptime=tmpstr[l]+"s";
						tmpres+="<td>"+tmptime+" Idle</td>";
					}
				} else if(l==2) { if(tmpstr[l].replace(/\\c/g,"\,")!='0') { tmpres+="<td>online</td>"; } else { tmpres+="<td>offline</td>"; }
				} else if(l==3) {
					tmpstr2=tmpstr[l];
					if((tmpstr2.indexOf("127.0.0.1")==0)||
					   (tmpstr2.indexOf("http://127.0.0.1")==0)||
					   (tmpstr2.indexOf("http://localhost")==0)||
					   (tmpstr2.indexOf("http://localhost")==0)||
					   (tmpstr2.indexOf("http://10.0.0.")==0)||
					   (tmpstr2.indexOf("10.0.0.")==0)||
					   (tmpstr2.indexOf("http://192.168.")==0)||
					   (tmpstr2.indexOf("192.168.")==0)) {
						http://www.ip-adress.com/ip_tracer/
						 tmpres+="<td><a href=http://www.ip-adress.com/ip_tracer/"+window.location.hostname+">"+window.location.hostname+"</a></td>";
					} else { tmpres+="<td><a href=http://www.ip-adress.com/ip_tracer/"+tmpstr[l]+">"+tmpstr[l]+"</a></td>"; }
				} else if(l==4) { if(tmpstr[l]=='-') {tmpres+="<td>3prt cli</td>";} else
						{
							if(tmpstr[l].indexOf("MDVC")==0){
								tmpres+="<td><a href=http://natvig.com/mdbin/>"+tmpstr[l]+"</a></td>";
							} else { tmpres+="<td>"+tmpstr[l]+"</td>"; }
						}
					} else if(l==5) {
						// Username column (only in who -a)
						tmpres+="<td>"+tmpstr[l]+"</td>";
					}
			}
			tmpres+="</tr>";
		}
		tmpres+="</Table>";
		resetlastcommand();
	}
	return tmpres;
}
function resetlastcommand() {
	Users.length=0;
	Cards.length=0;
	Users=[];
    Cards=[];
	TmpText='';
}
function printfinerange2(dice,lRange,start,stop) {
	var lsys=Les("system");
	var lnavn=Les("navn");
	var error=false;
	var tmpstr="";
	var bruker="";
	var tmpcommand;
	var tdif;
    var SLorPlayer=false;
	if((start!=stop)&&(StatON==true)) {
        var Tmpval=Stat_Mean(1,'',1);
        if((Tmpval!='')&&(Tmpval!='<BR>')&&(Tmpval!='Nada data.')) { TmpText='<I>'+Tmpval+'</I>'; }
	}
	var tmpcommand2=printlastcommand();
	if((tmpcommand2.length>0)&&(tmpcommand2!=undefined)) { PrintFineCache.push(tmpcommand2); }

	for(t=start+1;t<=stop;t++) {
		if(t!=start) {
			if(PrintFineCache.length!=0) {
				if((PrintFineCache[PrintFineCache.length-1]!='<BR>')&&(PrintFineCache[PrintFineCache.length-1]!='<HR>')) {
					tdif=dice.sekdif(t-1,t);
					if(tdif>(60*15)) {
						if(tdif>(60*60)) { PrintFineCache.push('<HR>');
						} else { PrintFineCache.push('<BR>'); }
					}
				}
			}
		}

        if(dice.readbruker(t)=='SL') SLorPlayer=true;
        if(dice.readbruker(t)==lnavn) SLorPlayer=true;

		tmpstr=dice.readresultat(t);
		tmpcommand=dice.readcommand(t);
		tmpstr=bling(tmpcommand,tmpstr,dice.readsystem(t),t,dice);
		if(tmpcommand==3) {
			if((tmpstr.length>0)&&(tmpstr!=undefined)) { PrintFineCache.push(tmpstr); }
		} else if((tmpcommand==4)||(tmpcommand==5)||(tmpcommand==6)||(tmpcommand==7)) {  //PULL 4 , PUSH 5 , SWITCH 6, CREATE 7
			if((tmpstr.length>0)&&(tmpstr!=undefined)) {
                if((lnavn==dice.readbruker(t))||(""==dice.readbruker(t))) {
                    if((tmpstr.length>0)&&(tmpstr!=undefined)) { PrintFineCache.push(tmpstr); }
                } else {
                    if((tmpstr.length>0)&&(tmpstr!=undefined)) { PrintFineCache.push(dice.readbruker(t)+" - "+tmpstr); }
                }            
            }
        } else {
			if((lnavn==dice.readbruker(t))||(""==dice.readbruker(t))) {
				if((tmpstr.length>0)&&(tmpstr!=undefined)) { PrintFineCache.push(tmpstr); }
			} else {
				if((tmpstr.length>0)&&(tmpstr!=undefined)) { PrintFineCache.push(dice.readbruker(t)+" - "+tmpstr); }
			}
		}
	}

	var lLastIdx=dice.lengthraw()-1;
	if(dice.isError(lLastIdx)){
		var endbruker=dice.readbruker(lLastIdx);
		if (endbruker == lnavn) {
			var endvalue=dice.readraw(lLastIdx);
			if (lastseenerror != endvalue) {
				lastseenerror = endvalue;
                SetInnerHTML("topimg","<IMG src=amiga_guru_meditation.gif name=guru id=guru width=100% onclick=LeftDelError()>");
				document.bgColor = "black";
				ErrorResetTimer=setTimeout("SettDice(LastErrorText)",500);
				tfocus_terning=setTimeout(function() { document.getElementById('terning').focus(); },600);
			}
		}
	}

	tmpcommand2="";
    var tmplRange=lRange;
    if((lRange>=dice.lengthraw())||(lRange<=0)) { lRange=dice.lengthraw()-1; }
    t=PrintFineCache.length-1;
    do {
		tmpcommand2=tmpcommand2+PrintFineCache[t];
		if((PrintFineCache[t]!='<BR>')&&(PrintFineCache[t]!='<HR>')) { tmpcommand2+='<BR>'; } else if(tmplRange==0) lRange++;        
        lRange--;
        t--;
    } while (lRange>0);
    if(tmpcommand2=='undefined<BR>') tmpcommand2='';
    SetInnerHTML("ext",tmpcommand2);

    return SLorPlayer;
}
function LeftDelError() {
	delerror();
	tfocus_terning=setTimeout(function() { document.getElementById('terning').focus(); },600);
}
function SettPrintFineLength(range) {
	if(isNumber(range)) {
		PrintFineLength=range;
		localStorage.setItem('mdvc_PrintFineLength',range);
	}
}
function GettPrintFineLength() {
	var tmp=localStorage.getItem('mdvc_PrintFineLength');
	if((isNumber(tmp)==false)||(tmp==undefined)||(tmp==""))  { tmp=50; }
	PrintFineLength=tmp;
	return tmp;
}
function printfineRP(dice) {
  var SLorPlayer=false;
  
  var tmpPrintFineLength=PrintFineLength;
  SLorPlayer=printfinerange2(dice,tmpPrintFineLength,diceposcnt,dice.lengthraw()-1);
  diceposcnt=dice.lengthraw()-1;
  var lsys=Les('system');
  if(lsys==5){
	print_fortune_points(idice.readfortunepoints(),FP_Type,'fp');
  }
  if(SLorPlayer) ClearHelp();
}
function delerror() {
/*////////////////////////////////////////////////////////////////////*/
/* Runs if there is a click on the anwere on form the form from       */
/* from onclick="delerror()" tag in BODY tag. Removes AMIGA error     */
/* message                                                            */
	SuperWatchdog();
    SetInnerHTML("topimg",'');						/* Removes blining guru meditation error message */
	document.bgColor = gbgColor;
	document.fgColor = gfgColor;
	document.alinkColor = galColor;
	document.linkColor = glcColor;
	document.vlinkColor = gvlColor;

	document.getElementById('BigR').style.color = gfgColor;
}
function scheduleRefresh(callback, delay) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(callback, delay);
}
function refreshHTML() {
////////////////////////////////////////////////////////////////////////////
/* This is function called regulary by a timed event, to pull the server for dice information */
/* INPUT: logedinn global variable, true if the GM is logedinn to the server */
/* OUTPUT: None. */
     add_log('refreshHTML');
   	 ReLoadTerninger();			/* Reload dice results from the server */
}
function refreshHTMLrp() {
     GetHTMLrp();
     printfineRP(idice);
}
function ResetServer(restoreLocal = false) {
   var nowtime=new Date;
   var t1=nowtime.getTime();
   var t2=LastReset.getTime();
   if((t1-t2)>45000){
       LastReset=new Date;
	   withoutCommand="";
       restoreDiceHistory();
	   var bruker=Les("navn");
	   var system=Les("system");
	   if((system==5)||(system==6)||(system==7)){
	          target=Les("target");
	          if(target=='0') { target=''; }
	    }else{
	          target=6;
	    }

       add_log('ResetServer: GET Reset opened');
		var browserParams = "";
		if (mdvcversion) {
			// MDVC client - use the version from URL parameter
			browserParams = "&mdvcversion="+mdvcversion;
		} else {
			// Regular browser - detect and send browser/version
			var browserid=browser_ID();
			var browseridSplit=browserid.split(",");
			browserParams = "&browser="+browseridSplit[0]+"&version="+browseridSplit[1];
		}
       req.open("GET", ":8081/terning.html?kom=R&system="+system_navn[system]+"&navn="+bruker+"&targetdefault="+target+"&tid="+new Date().getTime()+"&browsertag="+GetBrowserTab()+browserParams,true);
       req.onreadystatechange = function(){
                if(req.readyState==4){
                   add_log('ResetServer: Return. readyStat='+req.readyState+'. status='+req.status+'.responseText='+req.responseText);
                } else {
                    add_log('ResetServer: Return. readyStat='+req.readyState+'.');
                }

               if (req.readyState == 4&&req.status == 200&&req.responseText!="") {
                     if(req.responseText=="OK")
                     justloaded=false;
               }
       }
       req.send(null);
       add_log('ResetServer: GET Reset sendt');
   } else if (restoreLocal) restoreDiceHistory();
}
function NewUser() {
	SuperWatchdog();
	if(Les('navn')!=''){
        Set('navn',Login2Unicode(Les('navn')));
		AddLog('navn',Les('navn'),Les('system'));
		LogPosUser=-1;
	}
	dawn();
}
function restoreDiceHistory() {
    diceposcnt = 0;
    PrintFineCache.length = 0;
    idice.clearraw();
    RerefreshLog2('data');
}
function ResetthisFunc() {
    // Manual local resets still work during the server reset cooldown.
    ResetServer(true);
}
function ReLoadTerninger() {
////////////////////////////////////////////////////////////////////////////
/* Used to periodacaly refresh the reading of dice form the server  */
/* called from refreshHTML() */
/* INPUT: none */
/* OUTPUT: none */
	GetHTMLrp();
}
function GetColorGrade(val,start,stop) {
	var s=2;
	var e;

	if(val>stop) { val=stop; }
	if(val<start) { val=start; }
	e=s*(val-stop)/(start-stop);
    if(e>s) { e=s; }
    e=s-e;

    if(e<((s/2)*1)) {
		return "FF"+decimalToHex(Math.round(e*255/(s/2)),2)+"00";
    } else {
		return decimalToHex(Math.round((s-e)*255/(s/2)),2)+"FF00";
	}
}
function GetColorGrade2(val,start,stop) {
	var e;

	if(val>stop) { val=stop; }
	if(val<start) { val=start; }
	e=(val-stop)/(start-stop);

	return decimalToHex(Math.round(e*255),2)+"0000";

}
function decimalToHex(d, padding) {
    var hex = Number(d).toString(16);
    padding = typeof (padding) === "undefined" || padding === null ? padding = 2 : padding;

    while (hex.length < padding) {
        hex = "0" + hex;
    }

    return hex;
}
function scheduleWatchdog() {
    if (watchdogtimer === undefined) watchdogtimer = setTimeout(watchdog, 1000);
}
function watchdog() {
    watchdogtimer = undefined;
   var tmplog='';
    var nowtime=new Date;
    var t1=nowtime.getTime();
    if((undefined==LastWatchdog)) {
        LastWatchdog=new Date;
    }
    var t2=LastWatchdog.getTime();
    if((t1-t2)>750){
        LastWatchdog=new Date;
        if(watchdogcnt>0) tmplog+='watchdog: watchdogcnt='+watchdogcnt+'. ';
    	if(watchdogcnt>5) {
    		document.getElementById('BigR').style.color = '#'+GetColorGrade2(watchdogcnt-6,0,5);
    	} else {
    		document.getElementById('BigR').style.color = '#'+GetColorGrade2(5-watchdogcnt,0,5);
    	}
    	if((reqHTML.readyState==0)||(reqHTML.readyState==4)) { watchdogcnt++; } else {watchdogcnt=0;}
    	if(watchdogcnt>10) {
    	    nowtime=new Date;
            t1=nowtime.getTime();
            t2=LastReset.getTime();
            tmplog+='LastReset dif='+(t1-t2)+'. ';
            if((t1-t2)>7500){
         		watchdogcnt=0;
        		syschange();
        		EnableInput("terning",true);
        		ResetServer();
                scheduleRefresh(refreshHTML, 1000);
            } else {
                watchdogcnt=0;
            }
        }
        if(tmplog!='') add_log(tmplog);
    }
    scheduleWatchdog();
}
function SuperWatchdog() {
    // Input handlers also call this function. They must not start parallel loops.
    clearTimeout(SuperWatchdogtimer);
    SuperWatchdogtimer = setTimeout(SuperWatchdog, 1000);
    if (Date.now() - LastWatchdog.getTime() > 2500) scheduleWatchdog();
}
var GetHTMLrp_interval = 0;
var GetHTMLrp_time = new Date();
function GetHTMLrp() {
    clearTimeout(refreshTimer);
////////////////////////////////////////////////////////////////////////////////////
/* Get data from the server, dice an so forth, called from ReLoadTerninger() */
/* It will also when data is recived sett the refreshHTML() to be caled in 0.25seconds */
/* An event is settup so that the javascript can continue, this only reacts when the server */
/* answers. When data is recived form the server the function calles printfine that prints the dice */
/* INPUT: password, the GMs server password */
/* OUTPUT: */
	var bruker=Les("navn");
	var system=Les("system");
	if((system==5)||(system==6)||(system==7)){
		target=Les("target");
		if(target=='0') { target=''; }
	}else{
		target=6;
	}
	add_log('GetHTMLrp: Get kom=T');
    endTime = new Date();
    GetHTMLrp_interval=endTime-GetHTMLrp_time;
    GetHTMLrp_time=endTime;
	reqHTML.open("GET", "?kom=T&system="+system_navn[system]+"&navn="+bruker+"&targetdefault="+target+"&tid="+new Date().getTime()+"&browsertag="+GetBrowserTab(),true); /* ask the server too deliver the roled dice */
	reqHTML.onreadystatechange = function(){													/* setts up an event to be called wen the server responds */
	    if(reqHTML.readyState==4){
	       add_log('GetHTMLrp: Return. readyStat='+reqHTML.readyState+'. status='+reqHTML.status+'.responseText='+reqHTML.responseText);
	    } else {
	        add_log('GetHTMLrp: Return. readyStat='+reqHTML.readyState+'.');
	    }
		if (reqHTML.readyState == 4&&reqHTML.status == 200&&reqHTML.responseText!="") {	/* iF all is OK, add data to the idice object */
			if(reqHTML.responseText!="OK") {												/* Refresh from server is indicated by OK, this is to see if the client is lisening still */
				idice.addraw(reqHTML.responseText);
				AddLog2('data',reqHTML.responseText);
				printfineRP(idice);															/* print the dice object to the form */
			}
			var nowtime2=new Date();
			var ti1=nowtime2.getTime();
			var ti2=LastRefreshHTML.getTime();
			LastRefreshHTML=new Date();
			if((ti1-ti2)<2000){ LastRefreshHTMLfastCnt++; } else { LastRefreshHTMLfastCnt=0; }
			add_log('GetHTMLrp: LastRefreshHTML dif:'+(ti1-ti2)+'. FastCnt:'+LastRefreshHTMLfastCnt);
			if(LastRefreshHTMLfastCnt>19){
				LastRefreshHTMLfastCnt=0;
				add_log('GetHTMLrp: setTimeout(FastReset(),250)');
				scheduleRefresh(FastReset, 250);
			} else {
				add_log('GetHTMLrp: setTimeout(refreshHTML(),250)');
				scheduleRefresh(refreshHTML, 250);
			}
		} else if (reqHTML.readyState == 4&&reqHTML.status == 200) {
				var nowtime2=new Date();
				var ti1=nowtime2.getTime();
				var ti2=LastRefreshHTML.getTime();
				LastRefreshHTML=new Date();
				if((ti1-ti2)<2000){ LastRefreshHTMLfastCnt++; } else { LastRefreshHTMLfastCnt=0; }
				add_log('GetHTMLrp: LastRefreshHTML dif:'+(ti1-ti2)+'. FastCnt:'+LastRefreshHTMLfastCnt);
				if(LastRefreshHTMLfastCnt>9){
					LastRefreshHTMLfastCnt=0;
					add_log('GetHTMLrp: setTimeout(FastReset(),250)');
					scheduleRefresh(FastReset, 250);
				} else {
					add_log('GetHTMLrp: setTimeout(refreshHTML(),250)');
					scheduleRefresh(refreshHTML, 250);
				}
		} else if (reqHTML.readyState == 4 && (reqHTML.status == 401 || reqHTML.status == 403)) {
			// Session expired or unauthorized - redirect to login
			add_log('GetHTMLrp: Session expired ('+reqHTML.status+'), redirecting to login');
			alert('Sesjonen har utløpt. Du blir omdirigert til innlogging.');
			window.location.href = '/';
		} else if (reqHTML.readyState == 4) {
			add_log('GetHTMLrp: setTimeout(FastReset(),250)');
			scheduleRefresh(FastReset, 250);
		}
	}
    watchdogcnt=0;
    var nowtime=new Date();
    var t1=nowtime.getTime();
    var t2=LastWatchdog.getTime();
    add_log('GetHTMLrp: LastWatchdog dif='+(t1-t2)+'. watchdogcnt=0.');
    if((t1-t2)>5000){
       LastWatchdog=new Date();
       scheduleWatchdog();
       add_log('GetHTMLrp: setTimeout(watchdog(),1000).');
	}
	reqHTML.send(null);																		/* The server request is setup so we send it. */
}
function CheckAjax() {
////////////////////////////////////////////////////////////////////////////////////
// Check if the server is ready to ansver by ajax
// if not we will have ot restart comunications.
	var bruker=Les("navn");

	HyperHTML.open("GET", ":8081/terning.html?kom=V&navn="+bruker,true); 	/* ask the server too check if ajax for bruker is running */
	HyperHTML.onreadystatechange = function(){																	/* setts up an event to be called wen the server responds */
		if (HyperHTML.readyState == 4&&HyperHTML.status == 200&&HyperHTML.responseText!="") {	/* iF all is OK, add data to the idice object */
			var lresponse=HyperHTML.responseText;
			var mySplitResult=lresponse.split("#");
			if(mySplitResult.length=2) {
				if(mySplitResult[0]==0) {			// Not online
					if(mySplitResult[1]>25) {		// Not online for 13sec
						add_log('CheckAjax: GetHTMLrp().');
						GetHTMLrp();
					}
				}
			}
		}
	}

	HyperHTML.send(null);																		/* The server request is setup so we send it. */
    clearTimeout(HyperWatchdogtimer);
    HyperWatchdogtimer = setTimeout(CheckAjax, 60000);
}
function FastReset() {
     add_log('FastReset: start')
     LastReset.setTime(0);
     LastWatchdog.setTime(0);

	 ResetthisFunc();

     add_log('FastReset: t=setTimeout(refreshHTML(),2500)');
     scheduleRefresh(refreshHTML, 2500);
}
function GetTerningTimeout() {
	EnableInput("terning",true);
    clearTimeout(refreshTimer);
	if(tt_in_use){
		clearTimeout(tt);
		tt_in_use=false;
	}
}
function GetHTMLterningRP(system,bruker,terning,target) {
	if(system==9/*m0*/) terning=Mutant0_pre(terning);
    if(system==10/*labyrinth*/) terning=Labyrinth_pre(terning);
    if(system==11/*ss*/) terning=SS_pre(terning);
	tt_in_use=false;
	EnableInput("terning",false);
	tmp=escape(terning);
    tmp=tmp.replaceAll("%F8","ø");
    tmp=tmp.replaceAll("%F6","ö");
    tmp=tmp.replaceAll("%E6","æ");
    tmp=tmp.replaceAll("%E5","å");
    tmp=tmp.replaceAll("%E4","ä");
    tmp=tmp.replaceAll("%D8","Ø");
    tmp=tmp.replaceAll("%D6","Ö");
    tmp=tmp.replaceAll("%C6","Æ");
    tmp=tmp.replaceAll("%C5","Å");
    tmp=tmp.replaceAll("%C4","Ä");
	tmp=tmp.replaceAll(/\+/g,"%2B");
	tmp=tmp.replaceAll(/\//g,"%2F");
	req.open("GET", ":8081/terning.html?kom=RND&system="+system_navn[system]+"&terning="+tmp+"&navn="+bruker+"&targetdefault="+target+"&tid="+new Date().getTime()+"&browsertag="+GetBrowserTab(),true);
	req.onreadystatechange = function(){
		if (req.readyState == 4&&req.status == 200) {
			var lresponseText=req.responseText;
			if(lresponseText.indexOf("OK")==0) {
				EnableInput("terning",true);
				var mySplitResult1=lresponseText.split("<BR>");
				if(mySplitResult1.length==2) {
					var lresponse=mySplitResult1[1];
					var mySplitResult2=lresponse.split("#");
					add_log('GetHTMLterningRP: '+mySplitResult2[0]+'#'+mySplitResult2[1]);
					if(mySplitResult2[0]==0) {			// Not online
						if(mySplitResult2[1]>25) {		// Not online for 13sec
							add_log('GetHTMLterningRP: GetHTMLrp().');
							GetHTMLrp();
						}
					}
				}
			}else{
				var mySplitResult1=lresponseText.split("<BR>");
				if(mySplitResult1.length==2) {
					var lresponse=mySplitResult1[1];
                    if(lresponse) {
                        var mySplitResult2=lresponse.split("#");
                        add_log('GetHTMLterningRP: '+mySplitResult2[0]+'#'+mySplitResult2[1]);
                        if(mySplitResult2[0]==0) {			// Not online
                            if(mySplitResult2[1]>25) {		// Not online for 13sec
                                add_log('GetHTMLterningRP: GetHTMLrp().');
                                GetHTMLrp();
                            }
                        }
                    }
				}
				alert("Timeout Error!");
			}
		}
	}
	req.send(null);
}
function SendCommand(command,parameter,bruker) {
    parameter=parameter.replace(/ /g,"%20");
	req.open("GET", "?kom="+command+parameter+"&navn="+bruker+"&tid="+new Date().getTime()+"&browsertag="+GetBrowserTab(),true);			/* ask the server too deliver the roled dice */

    if(command=='C'){
        if(parameter.indexOf('&par=L&name=')==0){
            if(parameter=='&par=L&name='){
                req.onreadystatechange = function(){													/* setts up an event to be called wen the server responds */
                    if (req.readyState == 4&&req.status == 200&&req.responseText!=""&&req.responseText!="OK") {	/* iF all is OK, add data to the idice object */
                        var tmpstr=req.responseText;
                        tmpstr=tmpstr.replace(/\,/g,"\\c");
                        tmpstr=tmpstr.replace(/<BR>/g,"\,");
                        var FlistSplit=tmpstr.split(",");
                        if(FlistSplit.length>0){
                            var t=0;
                            Cards[0]='0';
                            while(t<FlistSplit.length){
                                Cards[t+1]=FlistSplit[t];
                                t++;
                            }
                            printfineRP(idice);
                        }
                    }
                }
            } else {
                req.onreadystatechange = function(){													/* setts up an event to be called wen the server responds */
                    if (req.readyState == 4&&req.status == 200&&req.responseText!=""&&req.responseText!="OK") {	/* iF all is OK, add data to the idice object */
                        var tmpstr=req.responseText;
                        tmpstr=tmpstr.replace(/\,/g,"\\c");
                        tmpstr=tmpstr.replace(/<BR>/g,"\,");
                        var FlistSplit=tmpstr.split(",");
                        if(FlistSplit.length>0){
                            var t=1;
                            var l=1;
                            var c=parseInt(FlistSplit[0])-1;
                            Cards[0]='1';
                            while(t<FlistSplit.length){
                                if(FlistSplit[t]!=''){
                                    Cards[l++]=(t+c)+','+FlistSplit[t];
                                }  
                                t++;
                            }
                            printfineRP(idice);
                        }
                    }
                }
            }
        }
	} else if(command=="U"){
		req.onreadystatechange = function(){													/* setts up an event to be called wen the server responds */
			if (req.readyState == 4&&req.status == 200&&req.responseText!=""&&req.responseText!="OK") {	/* iF all is OK, add data to the idice object */
				var tmpstr=req.responseText;
				// Check for meter display (special format from entropy meter)
				if(tmpstr.indexOf("METER:")==0) {
					Users.length=0;
					Users=[];
					var meterHtml = tmpstr.substring(6); // Remove "METER:" prefix
					if(document.getElementById("ext")) {
						document.getElementById("ext").innerHTML = meterHtml;
					}
					return;
				}
				tmpstr=tmpstr.replace(/\,/g,"\\c");
				tmpstr=tmpstr.replace(/<BR>/g,"\,");
				var FlistSplit=tmpstr.split(",");
				if(FlistSplit.length>0){
					var t=0;
					while(t<FlistSplit.length){
						if(FlistSplit[t]=="") { break; }
						Users[t]=FlistSplit[t];
						t++;
					}
					t++;
					var l=0;
					while(t<FlistSplit.length){
						if(FlistSplit[t]=="") { break; }
						Users[l]+=','+MyTrim(FlistSplit[t]);
						t++;
						l++;
					}
					t++;
					l=0;
					while(t<FlistSplit.length){
						if(FlistSplit[t]=="") { break; }
						Users[l]+=','+MyTrim(FlistSplit[t]);
						t++;
						l++;
					}
					t++;
					l=0;
					while(t<FlistSplit.length){
						if(FlistSplit[t]=="") { break; }
						Users[l]+=','+MyTrim(FlistSplit[t]);
						t++;
						l++;
					}
					t++;
					l=0;
					while(t<FlistSplit.length){
						if(FlistSplit[t]=="") { break; }
						Users[l]+=','+MyTrim(FlistSplit[t]);
						t++;
						l++;
					}
					t++;
					l=0;
					while(t<FlistSplit.length){
						if(FlistSplit[t]=="") { break; }
						Users[l]+=','+MyTrim(FlistSplit[t]);
						t++;
						l++;
					}

					printfineRP(idice);
				}
			}
		}
	}else {
		if(command=="W"){ //SendCommand("W","TO="+tmpstr+"&MSG="+compar,passord);
			resetlastcommand();
			req.onreadystatechange = function(){													/* setts up an event to be called wen the server responds */
				if (req.readyState == 4&&req.status == 200&&req.responseText!="") {	/* iF all is OK, add data to the idice object */
					resetlastcommand();
					printfineRP(idice);
				}
			}
		}
	}
	req.send(null);																		/* The server request is setup so we send it. */
}
function RemoveQouted(par) {
    var RetStr='';
    if((par.indexOf('\'')>-1)||(par.indexOf('\"')>-1)){
        var t;
        var InQoutes=false;
        var TmpChr;
        for(t=0;t<par.length;t++){
            TmpChr=par[t];
            if((TmpChr=='\'')||(TmpChr=='\"')) {
                if(InQoutes==true) {InQoutes=false;} else {InQoutes=true;}
            } else {
                if(InQoutes==false) { RetStr+=TmpChr;}
            }
        }
    } else { RetStr=par; }
    return RetStr;
}
function Parameter2Array(par) {
    var ParSplit=par.split(' ');
    var InQoutes1=false;
    var InQoutes2=false;
    var RetArray=new Array;
    var LenParSplit=ParSplit.length;
    var t;
    var TmpVal;
    var TmpChr;
    var TmpChrLast;
    var Qoute='';

    for(t=0;t<LenParSplit;t++){
        TmpVal=ParSplit[t];
        TmpChr=TmpVal[0];

        if((InQoutes1==false)&&(InQoutes2==false)){
            if(TmpChr=='\'') { InQoutes1=true;
            } else if(TmpChr=='\"') { InQoutes2=true;
            } else {
                RetArray.push(TmpVal);
            }
        }

        if((InQoutes1)||(InQoutes2)){
            TmpChrLast=TmpVal[TmpVal.length-1];
            if((TmpChr=='\'')||(TmpChr=='\"')) { TmpVal=TmpVal.slice(1,TmpVal.length); }
            if((TmpChrLast=='\'')||(TmpChrLast=='\"')) {
                TmpVal=TmpVal.slice(0,TmpVal.length-1);
                InQoutes1=false;
                InQoutes2=false;
                RetArray.push(Qoute+TmpVal);
            }
            Qoute+=TmpVal+' ';
        }
    }
    for(t=0;t<RetArray.length;t++)
		if(RetArray[t]=='') RetArray.splice(t,1);

    return RetArray;
}
function IsDice(txt) {
    var res=false;
    if((txt!='')&&(txt!=undefined)){
        var lowtxt=txt.toLowerCase();
        txt=lowtxt.replace(/d/g,"t");
        var Tpos=txt.indexOf("t");
        var ResSplit1=txt.split("t");
        if(ResSplit1.length=2){
           if((false==isNaN(ResSplit1[0]))&&(false==isNaN(ResSplit1[1]))) { res=true; }
        }
    }
    return res
}
function m_product_c(k,n) {
    var i=1;
    var result=1;
    for(i=1;i<=k;++i){
        result=((n-(k-i))/i)*result;
    }
    return result;
}
function m_product_cf(n,k) {
    var i=1;
    var result=1;
    for(i=1;i<=k;++i){
        result=((n-(k-i))/i)*result;
    }
    return result;
}
function chance_calc_single(min,max,amount,desired_result) {
/*
* The following functions calculates the probability of n items with x sides
* that add up to a value of s. The formula for this is included below.
*
* The formula comes from. http://mathforum.org/library/drmath/view/52207.html
*
*s=sum
*n=number of items
*x=sides
*(s-n)/x
* SUM  (-1)^k * C(n,k) * C(s-x*k-1,n-1)
* k=0
*
*/
    var range=(max-min)+1;
    var series=Math.ceil((desired_result-amount)/range);
    var i;
    --amount;
    var chances=0;
    for(i=0;i<=series;++i){
        var tmp1=Math.pow((-1),i);
        var tmp2=m_product_cf(amount+1,i);
        var tmp3=m_product_cf(desired_result-(range*i)-1,amount);
        chances+=Number(tmp1*tmp2*tmp3);
    }
    return chances;
}
function NormalDensityZx(x, Mean, StdDev) {
/*  probability.js      12-25-2008      JavaScript
    Copyright (C)2008 Steven Whitney.
    Initially published by http://25yearsofprogramming.com.

    This program is free software; you can redistribute it and/or
    modify it under the terms of the GNU General Public License (GPL)
    Version 3 as published by the Free Software Foundation.
    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.
    You should have received a copy of the GNU General Public License
    along with this program; if not, write to the Free Software
    Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301, USA.

Functions related to probability calculations.

*/
//----------------------------------------------------------------------------------------------
// Calculates a point Z(x), the Probability Density Function, on any normal curve.
// This is the height of the point ON the normal curve.
// For values on the Standard Normal Curve, call with Mean = 0, StdDev = 1.
    var a = x - Mean;
    return Math.exp(-(a * a) / (2 * StdDev * StdDev)) / (Math.sqrt(2 * Math.PI) * StdDev);
}
function StandardNormalQx(x) {
// Calculates Q(x), the right tail area under the Standard Normal Curve.
    if(x === 0) // no approximation necessary for 0
        return 0.50;

    var t1,t2,t3,t4,t5,qx;
    var negative = false;
    if(x < 0)
    {
        x = -x;
        negative = true;
    }
    t1 = 1 / (1 + (0.2316419 * x));
    t2 = t1 * t1;
    t3 = t2 * t1;
    t4 = t3 * t1;
    t5 = t4 * t1;
    qx = NormalDensityZx(x,0,1) * ((0.319381530 * t1) + (-0.356563782 * t2) +
                                (1.781477937 * t3) + (-1.821255978 * t4) + (1.330274429 * t5));
    if(negative == true)
        qx = 1 - qx;
    return qx;
}
function StandardNormalPx(x) {
// Calculates P(x), the left tail area under the Standard Normal Curve, which is 1 - Q(x).
    return 1 - StandardNormalQx(x);
}
function StandardNormalAx(x) {
// Calculates A(x), the area under the Standard Normal Curve between +x and -x.
    return 1 - (2 * StandardNormalQx(Math.abs(x)));
}
function NormUsikerhet(T) {
    var lowtxt=T.toLowerCase();
    T=lowtxt.replace(/d/g,"t");
    var ResSplit1=T.split("t");
    var res=-1;
    if(ResSplit1.length=2){
       if((false==isNaN(ResSplit1[0]))&&(false==isNaN(ResSplit1[1]))) {
            var x2=ResSplit1[0];
            var x1=ResSplit1[1];
            var a=0.232802657580863;
            var b=-4.01205808658111;
            var c=0.0801952720491511;
            var d=80.5036826991711;
            var e=2.54937043375413;
            var f=73.9061807057123;
            res=a + (b/x1) + (c/x2)+ (d/(x1*x1)) + (Math.E/(x2*x2)) + (f/(x1*x2));
       }
   }
   return res;
}
function expected_value_T(T) {      // B5 2d6=0, 2d6+1d6=3.5
    if(IsDice(T)){
        var lowT=T.toLowerCase();
        var lowT2=lowT.replace(/d/g,"t");
        var DiceSplit=lowT2.split("t");
        var DiceCnt=DiceSplit[0];
        var DiceType=DiceSplit[1];
        return DiceCnt*((1+Number(DiceType))/2);
    } else {
        return ((1+Number(T))/2);
    }
}
function expected_absolute_deviation(T) {
    var c;
    var ev=expected_value_T(T);
    var ead=0;
    for(c=1;c<=T;c++) { ead+=c-ev; }
    ead=ead/T;
    return ead;
}
function expected_squared_deviation(T) {
    var c;
    var ev=expected_value_T(T);
    var ead=0;
    for(c=1;c<=T;c++) { ead+=(c-ev)*(c-ev); }
    ead=ead/T;
    return ead;
}
function variance(T) {
    if(IsDice(T)){
        var lowT=T.toLowerCase();
        var lowT2=lowT.replace(/d/g,"t");
        var DiceSplit=lowT2.split("t");
        var DiceCnt=DiceSplit[0];
        var DiceType=DiceSplit[1];
        return DiceCnt*((DiceType*DiceType)-1)/12;
    } else {
        return ((T*T)-1)/12;
    }
}
function standard_deviation(T) {
    return Math.sqrt(variance(T));
}
function Stat_Raw_All(typ,bruker) {  // 0-enkelt terninger, 1- kombinasjoner av terninger
    var LText='';
    var len=idice.lengthraw();
    var t;
    var tmpres;
    var tmpbruker;

    for(t=0;t<len;t++){
        if(typ==0){ tmpres=idice.readStatEnkel(t); } else { tmpres=idice.readStatFlere(t); }
        tmpbruker=idice.readbruker(t);
        if((tmpres!='')&&(((tmpbruker.toLowerCase())==bruker)||(bruker==''))){
            LText+=tmpres;
            if(t<(len-1)) {LText+=', ';}
        }
    }
    return LText;
}
function Stat_Raw_T(typ,bruker,T) {
    var LText='';
    var len=idice.lengthraw();
    var t;
    var tt;
    var tmpres='';
    var tmpbruker;
    var ResSplit1=new Array;
    var ResSplit2=new Array;
    var ResArray=new Array();
    var Sum=0;

    for(t=0;t<len;t++){
        if(typ==0){ tmpres=idice.readStatEnkel(t)+""; } else { tmpres=idice.readStatFlere(t)+""; }
        tmpbruker=idice.readbruker(t);
        if(tmpres!=''){
            ResSplit1=tmpres.split(".");
            for(tt=0;tt<ResSplit1.length;tt++){
                ResSplit2=ResSplit1[tt].split(":");
                if((ResSplit2[0]==T)&&(((tmpbruker.toLowerCase())==bruker)||(bruker==''))) {ResArray.push(ResSplit2[1]);}
            }
        }
    }

    for(t=0;t<ResArray.length;t++){
        if(typ==0){ LText+=ResArray[t];
        } else {
            ResSplit2=ResArray[t].split(",");
            Sum=0;
            for(tt=0;tt<ResSplit2.length;tt++){
                Sum+=Number(ResSplit2[tt]);
            }
            LText+=Sum;
        }
        if(t<(ResArray.length-1)) {LText+=', ';}
    }

    return LText;
}
function Stat_Mean_T(typ,bruker,T,cnt) {     // cnt = 0 er alle, ellers s[ er d di x siste
    var LText='';
    var Lmean=0;
    var LmeanCnt=0;
    var len=idice.lengthraw();
    var t;
    var tt;
    var ttt;
    var tmpres='';
    var tmpbruker;
    var sum;
    var ResSplit1=new Array;
    var ResSplit2=new Array;
    var ResSplit3=new Array;
    var ResArray=new Array;
    var endpos;
    var B5typ=false;
    if((cnt==0)||(cnt>=len)||(cnt<0)) { endpos=len; } else { endpos=cnt; }

    t=len-1;
    do{
        if(typ==0){ tmpres=idice.readStatEnkel(t)+""; } else { tmpres=idice.readStatFlere(t)+""; }
        tmpbruker=idice.readbruker(t);
        if((tmpres!='')&&(((tmpbruker.toLowerCase())==bruker)||(bruker==''))){
            ResSplit1=tmpres.split(".");
            for(tt=0;tt<ResSplit1.length;tt++){
                ResSplit2=ResSplit1[tt].split(":");
                if(typ==0){
                    if((ResSplit2[0]==T)&&(false==isNaN(ResSplit2[1]))) {
                        ResArray.push(ResSplit2[1]);
                        LmeanCnt++;
                    }
                } else {
                    if(ResSplit2[0]==T) {
                        B5typ=isB5(t);
                        ResSplit3=ResSplit2[1].split(",");
                        sum=0;
                        if(B5typ){
                            if(Number(ResSplit3[0])==Number(ResSplit3[1])) { sum=0;
                            } else if(Number(ResSplit3[0])<Number(ResSplit3[1])) { sum=-ResSplit3[0];
                            } else { sum=ResSplit3[1]; }
                        } else {
                            for(ttt=0;ttt<ResSplit3.length;ttt++){
                                if(false==isNaN(ResSplit3[ttt])) {
                                    sum+=Number(ResSplit3[ttt]);
                                }
                            }
                        }
                        if((sum>0)||(B5typ==true)) {
                            ResArray.push(sum);
                            LmeanCnt++;
                        }
                    }
                }
            }
        }
        t--;
    } while((t>0)&&(LmeanCnt<endpos));

    for(t=0;t<ResArray.length;t++){
        if(false==isNaN(ResArray[t])){
            Lmean+=Number(ResArray[t]);

        }
    }

    if(LmeanCnt>0) {
        var tmean=Lmean/LmeanCnt;
        if(cnt!=0) {LText='Mean '; } else { LText=''; }
        if(typ==0){
            LText='T'+T+'= '+Math.round(100*tmean)/100;
        } else {
            LText=T+'= '+Math.round(100*tmean)/100;
        }
        if(B5typ){
            var sd=2.4152294577;
            var ex=0;
        }else {
            var sd=standard_deviation(T);
            var ex=expected_value_T(T);
        }
        var sda=(Math.abs(ex-tmean))/sd;
        if(sda>=0.01) {sda=(Math.round(100*sda))/100}
        else if(sda>=0.0001) {sda=(Math.round(10000*sda))/10000}
        else if(sda>=0.000001) {sda=(Math.round(1000000*sda))/1000000}
        else if(sda>=0.00000001) {sda=(Math.round(100000000*sda))/100000000}
        LText+=' Innenfor '+sda+' standard avik.';
        if(cnt==1){
            if(B5typ) {
                var Tluck=lucky_b5(typ,T,Lmean)*100;
            } else {
                var Tluck=lucky(typ,T,Lmean)*100;
            }

            if(Tluck<0) {
                Tluck=-Tluck;
                var ca=true;
            } else { var ca=false; }
            if(Tluck>100){
                var ReverceStat=true;
                var ReverceStatStr='mindre';
                Tluck=Tluck/100;
            } else {
                var ReverceStat=false;
                var ReverceStatStr='bedre';
            }

            if(Tluck>=0.01) {Tluck=(Math.round(100*Tluck))/100}
                else if(Tluck>=0.0001) {Tluck=(Math.round(10000*Tluck))/10000}
                else if(Tluck>=0.000001) {Tluck=(Math.round(1000000*Tluck))/1000000}

            if(ca==true){
                 var pm=NormUsikerhet(T);
                 if(pm>=0.5) {
                     pm=Math.round(pm);
                     LText+=' Sansynlighet for '+tmean+' eller '+ReverceStatStr+': '+Tluck+'% +/-'+pm+'%'  ;
                 } else {
                     LText+=' Sansynlighet for '+tmean+' eller '+ReverceStatStr+': '+Tluck+'%'  ;
                 }
            } else {
                 LText+=' Sansynlighet for '+tmean+' eller '+ReverceStatStr+': '+Tluck+'%';
            }
        }
    } else {
        if(typ==0){
            LText='Ingen T'+T;
        } else {
            LText='Ingen '+T;
        }
    }
    return LText;
}
function Stat_Median_T(typ,bruker,T) {
    var LText='';
    var Lmedian=0;
    var len=idice.lengthraw();
    var t;
    var tt;
    var ttt;
    var sum;
    var tmpres='';
    var tmpbruker;
    var ResSplit1=new Array;
    var ResSplit2=new Array;
    var ResSplit3=new Array;
    var ResArray=new Array();
    var B5typ=false;

    for(t=0;t<len;t++){
        if(typ==0){ tmpres=idice.readStatEnkel(t)+""; } else { tmpres=idice.readStatFlere(t)+""; }
        tmpbruker=idice.readbruker(t);
        if((tmpres!='')&&(((tmpbruker.toLowerCase())==bruker)||(bruker==''))){
            ResSplit1=tmpres.split(".");
            for(tt=0;tt<ResSplit1.length;tt++){
                ResSplit2=ResSplit1[tt].split(":");

                if(typ==0){
                    if(ResSplit2[0]==T) {ResArray.push(ResSplit2[1]);}
                } else {
                    if(ResSplit2[0]==T) {
                        B5typ=isB5(t);
                        ResSplit3=ResSplit2[1].split(",");
                        sum=0;
                        if(B5typ){
                            if(Number(ResSplit3[0])==Number(ResSplit3[1])) { sum=0;
                            } else if(Number(ResSplit3[0])<Number(ResSplit3[1])) { sum=-ResSplit3[0];
                            } else { sum=ResSplit3[1]; }
                        } else {
                            for(ttt=0;ttt<ResSplit3.length;ttt++){
                                if(false==isNaN(ResSplit3[ttt])) {
                                    sum+=Number(ResSplit3[ttt]);
                                }
                            }
                        }
                        if((sum>0)||(B5typ)) {
                            ResArray.push(sum);
                        }
                    }
                }
            }
        }
    }

    ResArray.sort(function(a,b){return a - b});

    t=(ResArray.length-1)/2;
    if(t>=0) {
        if(Math.round(t)!=t){
            Lmedian=Math.round(100*(ResArray[t-0.5]+ResArray[t+0.5]))/200;
        } else Lmedian=ResArray[t]
        if(typ==0){
            LText='Median T'+T+'= '+Lmedian;
        } else {
            LText='Median '+T+'= '+Lmedian;
        }
    } else {
        if(typ==0){
            LText='Ingen T'+T;
        } else {
            LText='Ingen '+T;
        }
    }

    return LText;
}
function Stat_Mean(typ,bruker,cnt) {
    var LText='';
    var len=idice.lengthraw();
    var t;
    var tt;
    var tmpres='';
    var tmpbruker;
    var LmeanCnt=0;
    var DiceA=new Array();
    var ResSplit1=new Array;
    var ResSplit2=new Array;
    var endpos;
    if((cnt==0)||(cnt>=len)||(cnt<0)) { endpos=len; } else { endpos=cnt; }

    t=len-1;
    do{
        if(typ==0){ tmpres=idice.readStatEnkel(t)+""; } else { tmpres=idice.readStatFlere(t)+""; }
        tmpbruker=idice.readbruker(t);
        if((tmpres!='')&&(((tmpbruker.toLowerCase())==bruker)||(bruker==''))){
            ResSplit1=tmpres.split(".");
            for(tt=0;tt<ResSplit1.length;tt++){
                ResSplit2=ResSplit1[tt].split(":");
                if((DiceA.indexOf(ResSplit2[0])==-1)&&(((false==isNaN(ResSplit2[0]))&&(typ==0))||((IsDice(ResSplit2[0]))&&(typ==1)))) {
                   DiceA.push(ResSplit2[0]);
                   LmeanCnt++;
                }
            }
        }
        t--;
    } while((t>0)&&(LmeanCnt<endpos));

    if(DiceA.length>0){
        if(typ==1){
            DiceA.sort(function(a,b){return expected_value_T(a) - expected_value_T(b)});
        } else {
            DiceA.sort(function(a,b){return a - b});
        }
        len=DiceA.length;
        for(t=0;t<len;t++){
            LText+=Stat_Mean_T(typ,bruker,DiceA[t],cnt)
        }
    } else {
        LText='Nada data.'
    }

    return LText;
}
function Stat_Median(typ,bruker) {

    var LText='';
    var len=idice.lengthraw();
    var t;
    var tt;
    var tmpres='';
    var tmpbruker;
    var DiceA=new Array();
    var ResSplit1=new Array;
    var ResSplit2=new Array;

    for(t=0;t<len;t++){
        if(typ==0){ tmpres=idice.readStatEnkel(t)+""; } else { tmpres=idice.readStatFlere(t)+""; }
        tmpbruker=idice.readbruker(t);
        if((tmpres!='')&&(((tmpbruker.toLowerCase())==bruker)||(bruker==''))){
            ResSplit1=tmpres.split(".");
            for(tt=0;tt<ResSplit1.length;tt++){
                ResSplit2=ResSplit1[tt].split(":");
                if((DiceA.indexOf(ResSplit2[0])==-1)&&(((false==isNaN(ResSplit2[0]))&&(typ==0))||((IsDice(ResSplit2[0]))&&(typ==1)))) {
                   DiceA.push(ResSplit2[0]);
                }
            }
        }
    }

    if(DiceA.length>0){
        if(typ==1){
            DiceA.sort(function(a,b){return expected_value_T(a) - expected_value_T(b)});
        } else {
            DiceA.sort(function(a,b){return a - b});
        }
        len=DiceA.length;
        for(t=0;t<len;t++){
            LText+=Stat_Median_T(typ,bruker,DiceA[t])+'<BR>'
        }
    } else {
        LText='Nada data.'
    }

    return LText;
}
function isNumber(n) {
  return !isNaN(parseFloat(n)) && isFinite(n);
}
function formatQuotaBytes(b) {
  if(b >= 1099511627776) return (b/1099511627776).toFixed(1)+' TB';
  if(b >= 1073741824) return (b/1073741824).toFixed(1)+' GB';
  if(b >= 1048576) return (b/1048576).toFixed(1)+' MB';
  if(b >= 1024) return (b/1024).toFixed(1)+' KB';
  return b+' B';
}
function runcommand(com,system,bruker) {	// If there is an command in the dice information, process it and return true, else return false.
	var lowcom=com.toLowerCase();

    if((lowcom=='hitloc')&&(system==5)){                        // B% og komannd hitloc, vis hitloc tabell
        b5_DrawHitLoc(0);
        return true;
	} else if((lowcom.indexOf("who ")==0)||(lowcom=="who")){		// the command is who, list online users
		var detailed = (lowcom=="who -a") ? "&detailed=1" : "";
		SendCommand("U",detailed,bruker);
		return true;//        012345
    } else if(lowcom.indexOf("game ")==0 || lowcom=="game"){		// Game GM system
        var gameArgs=lowcom.length>4?lowcom.substring(5).trim():'';
        var gameParts=gameArgs.split(/\s+/);
        var gameSub=gameParts[0]||'';
        var gameParam=gameParts.slice(1).join(' ');
        var playerName=bruker||Les("navn");
        var extEl=document.getElementById("ext");
        if(gameSub=='create' && gameParam) {
            var system=Les("system");
            var req2=new XMLHttpRequest();
            req2.open("GET","/terning.html?kom=GAMECREATE&name="+encodeURIComponent(gameParam)+"&system="+system+"&navn="+encodeURIComponent(playerName),false);
            req2.send();
            if(extEl) extEl.innerHTML='<B>'+req2.responseText+'</B><BR>'+extEl.innerHTML;
        } else if(gameSub=='delete' && gameParam) {
            var req2=new XMLHttpRequest();
            req2.open("GET","/terning.html?kom=GAMEDELETE&name="+encodeURIComponent(gameParam)+"&navn="+encodeURIComponent(playerName),false);
            req2.send();
            if(extEl) extEl.innerHTML='<B>'+req2.responseText+'</B><BR>'+extEl.innerHTML;
        } else if(gameSub=='invite' && gameParam) {
            var req2=new XMLHttpRequest();
            req2.open("GET","/terning.html?kom=GAMEINVITE&player="+encodeURIComponent(gameParam)+"&navn="+encodeURIComponent(playerName),false);
            req2.send();
            if(extEl) extEl.innerHTML='<B>'+req2.responseText+'</B><BR>'+extEl.innerHTML;
        } else if(gameSub=='uninvite' && gameParam) {
            var req2=new XMLHttpRequest();
            req2.open("GET","/terning.html?kom=GAMEUNINVITE&player="+encodeURIComponent(gameParam)+"&navn="+encodeURIComponent(playerName),false);
            req2.send();
            if(extEl) extEl.innerHTML='<B>'+req2.responseText+'</B><BR>'+extEl.innerHTML;
        } else if(gameSub=='accept' && gameParam) {
            var req2=new XMLHttpRequest();
            req2.open("GET","/terning.html?kom=GAMEACCEPT&name="+encodeURIComponent(gameParam)+"&navn="+encodeURIComponent(playerName),false);
            req2.send();
            if(extEl) extEl.innerHTML='<B>'+req2.responseText+'</B><BR>'+extEl.innerHTML;
        } else if(gameSub=='decline' && gameParam) {
            var req2=new XMLHttpRequest();
            req2.open("GET","/terning.html?kom=GAMEDECLINE&name="+encodeURIComponent(gameParam)+"&navn="+encodeURIComponent(playerName),false);
            req2.send();
            if(extEl) extEl.innerHTML='<B>'+req2.responseText+'</B><BR>'+extEl.innerHTML;
        } else if(gameSub=='enter' && gameParam) {
            var req2=new XMLHttpRequest();
            req2.open("GET","/terning.html?kom=GAMEENTER&name="+encodeURIComponent(gameParam)+"&navn="+encodeURIComponent(playerName),false);
            req2.send();
            if(extEl) extEl.innerHTML='<B>'+req2.responseText+'</B><BR>'+extEl.innerHTML;
        } else if(gameSub=='exit') {
            var req2=new XMLHttpRequest();
            req2.open("GET","/terning.html?kom=GAMEEXIT&navn="+encodeURIComponent(playerName),false);
            req2.send();
            if(extEl) extEl.innerHTML='<B>'+req2.responseText+'</B><BR>'+extEl.innerHTML;
        } else if(gameSub=='list') {
            var allParam=(gameParam=='all')?"&all=1":"";
            var req2=new XMLHttpRequest();
            req2.open("GET","/terning.html?kom=GAMELIST"+allParam+"&navn="+encodeURIComponent(playerName),false);
            req2.send();
            if(req2.status===200 && req2.responseText) {
                var lines=req2.responseText.split("\n");
                var html='<B>Games:</B><BR>';
                for(var gi=0;gi<lines.length;gi++) {
                    var parts=lines[gi].split("|");
                    if(parts.length>=4) {
                        html+=parts[0]+' ('+parts[1]+', system '+parts[2]+', '+parts[3]+' players'+(parts[4]?', '+parts[4]:'')+') ';
                        html+='<a href="" onclick="SettDice(\'game enter '+parts[0]+'\');return false;">[enter]</a><BR>';
                    }
                }
                if(extEl) extEl.innerHTML=html+'<BR>'+extEl.innerHTML;
            } else {
                if(extEl) extEl.innerHTML='<B>No games found.</B><BR>'+extEl.innerHTML;
            }
        } else if(gameSub=='info') {
            var infoName=gameParam||'';
            var req2=new XMLHttpRequest();
            req2.open("GET","/terning.html?kom=GAMEINFO&name="+encodeURIComponent(infoName)+"&navn="+encodeURIComponent(playerName),false);
            req2.send();
            if(req2.status===200) {
                var infoParts=req2.responseText.split("|");
                var html='<B>Game info:</B><BR>';
                for(var ii=0;ii<infoParts.length;ii++) html+=infoParts[ii]+'<BR>';
                if(extEl) extEl.innerHTML=html+'<BR>'+extEl.innerHTML;
            } else {
                if(extEl) extEl.innerHTML='<B>Error: '+req2.responseText+'</B><BR>'+extEl.innerHTML;
            }
        } else if(gameSub=='broadcast') {
            // game broadcast <from> <to> [on|off]  OR  game broadcast on/off
            var bcParts=gameParam.split(/\s+/);
            var bcFrom=bcParts[0]||'';
            var bcTo=bcParts[1]||'';
            var bcOn=bcParts[2]||'';
            var url="/terning.html?kom=GAMEBROADCAST&FROM="+encodeURIComponent(bcFrom)+"&TO="+encodeURIComponent(bcTo);
            if(bcOn) url+="&ON="+encodeURIComponent(bcOn);
            url+="&navn="+encodeURIComponent(playerName);
            var req2=new XMLHttpRequest();
            req2.open("GET",url,false);
            req2.send();
            if(extEl) extEl.innerHTML='<B>'+req2.responseText+'</B><BR>'+extEl.innerHTML;
        } else {
            if(extEl) extEl.innerHTML='<B>Usage: game create|delete|invite|uninvite|accept|decline|enter|exit|list|info|broadcast</B><BR>'+extEl.innerHTML;
        }
        return true;
    } else if(lowcom=="logout"){		// the command is logout, destroy session
		SendCommand("LOGOUT","",bruker);
		add_log('<BR><B>Logged out. Session destroyed. Please refresh the page to login again.</B>');
		return true;
	} else if(lowcom=="lobby"){		// return to lobby
		window.location.href = buildLobbyUrl();
		return true;
	} else if(lowcom.indexOf("passwd ")==0){		// Change own password
		var params = MyTrim(com.substring(7)).split(/\s+/);
		if(params.length != 2) {
			add_log('<BR><B>Usage: passwd oldpassword newpassword</B>');
			return true;
		}
		var oldPass = params[0];
		var newPass = params[1];
		var req = new XMLHttpRequest();
		req.open("POST", "/terning.html?kom=CHANGEPASSWORD", false);
		req.setRequestHeader("Content-Type", "application/json");
		req.send(JSON.stringify({ oldPassword: oldPass, newPassword: newPass }));
		if(req.status === 200) {
			add_log('<BR><B>'+req.responseText+'</B>');
		} else {
			add_log('<BR><B>Error: '+req.responseText+'</B>');
		}
		return true;
	} else if(lowcom.indexOf("usermod -l ")==0){		// Change own username
		var params = MyTrim(com.substring(11)).split(/\s+/);
		if(params.length != 2) {
			add_log('<BR><B>Usage: usermod -l newusername password</B>');
			return true;
		}
		var newUsername = params[0];
		var password = params[1];
		var req = new XMLHttpRequest();
		req.open("POST", "/terning.html?kom=CHANGEUSERNAME", false);
		req.setRequestHeader("Content-Type", "application/json");
		req.send(JSON.stringify({ newUsername: newUsername, password: password }));
		if(req.status === 200) {
			add_log('<BR><B>'+req.responseText+'</B>');
		} else {
			add_log('<BR><B>Error: '+req.responseText+'</B>');
		}
		return true;
	} else if(lowcom.indexOf("sessiontime")==0){		// Set session expiry time
		var params = MyTrim(com.substring(11)).split(/\s+/);
		var hours = params[0] || "";
		var req = new XMLHttpRequest();
		req.open("GET", "/terning.html?kom=SESSIONTIME&hours="+encodeURIComponent(hours), false);
		req.send();
		if(req.status === 200) {
			add_log('<BR><B>'+req.responseText+'</B>');
		} else {
			add_log('<BR><B>Error: '+req.responseText+'</B>');
		}
		return true;
    } else if(lowcom.indexOf("url ")==0){
        var compar=MyTrim(lowcom);
        var comarr=compar.split(" ");
        var TmpLoc=comarr[1];
        if(TmpLoc.indexOf("http")!=0){ TmpLoc="http://"+TmpLoc;}
        window.location.href=TmpLoc;
        return true;
   	} else if(lowcom.indexOf("color ")==0){
		var compar=MyTrim(lowcom);
		var comarr=compar.split(" ");
	    gbgColor = comarr[1];
	    gfgColor = comarr[2];
	    delerror();
	    return true;
	} else if(lowcom.indexOf("write ")==0){		// the command is who, list online users.
		var compar=MyTrim(com.substring(6,lowcom.length));
		var cxpos;
		var c1pos;
		var c2pos;
		var spacepos;
		var commapos;
		var par2;
		var tmpstr;
		var pararr=new Array();
        var pararren=new Array();
		do {
			c2pos=compar.indexOf("\"");
			c1pos=compar.indexOf("\'");
			spacepos=compar.indexOf(" ");
			commapos=compar.indexOf(",");
			if((c1pos==0)||(c2pos==0)) {								// User name enclosed in "/'
                pararren.push(true);
                compar=MyTrim(compar.substring(1,compar.length));
				c2pos=compar.indexOf("\"");
				c1pos=compar.indexOf("\'");
				if(c1pos<c2pos) {cxpos=c1pos;} else {cxpos=c2pos;}
				if(cxpos==-1){
					if(c1pos>-1) {cxpos=c1pos;} else {cxpos=c2pos;}
				}
				pararr[pararr.length]=MyTrim(compar.substring(0,cxpos));
				compar=compar.substring(cxpos+1,compar.length);
			} else {												// User name NOT enclosed in " '
                pararren.push(false);
				if(spacepos<commapos) {cxpos=spacepos;} else {cxpos=commapos;}
				if(cxpos==-1){
					if(spacepos>-1) {cxpos=spacepos;} else {cxpos=commapos;}
				}
				if(cxpos>-1){
					pararr[pararr.length]=MyTrim(compar.substring(0,cxpos));
					compar=compar.substring(cxpos,compar.length);
				}
			}
			if(compar[0]==',') {compar=compar.substring(1,compar.length);}
		} while ((compar[0]!=' ')&&(compar.indexOf(" ")>-1));

		tmpstr=MyTrim(compar);
		compar=tmpstr;
		c2pos=compar.indexOf("\"");
		c1pos=compar.indexOf("\'");
		if((c1pos==0)||(c2pos==0)){
            pararren.push(true);
			compar=compar.substring(1,compar.length);
			c2pos=compar.indexOf("\"");
			c1pos=compar.indexOf("\'");
			if((compar[compar.length-1]=='\"')||(compar[compar.length-1]=='\'')){
				compar=compar.substring(0,compar.length-1);
			}
		} else pararren.push(false);

		var t;
		var tmpstr2;
		tmpstr="";
		for(t=0;t<pararr.length;t++) {
		    if((pararr[t]!='')&&(pararr[t]!='')){
    			tmpstr2=pararr[t].replace(/\,/g,"\\c");
    			tmpstr2=tmpstr2.replace(/#/g,"\\h");
    		    tmpstr2=tmpstr2.replace(/\+/g,"\\p");
    			tmpstr+=tmpstr2.replace(/\&/g,"\\o");
    			if((t<(pararr.length-1))&&(tmpstr!="")) { tmpstr+=','; }
    	    }
		}

		tmpstr2=compar.replace(/\,/g,"\\c");
		tmpstr2=tmpstr2.replace(/#/g,"\\h");
	    tmpstr2=tmpstr2.replace(/\+/g,"\\p");
  	    tmpstr2=tmpstr2.replace(/</g,"\\l");
		compar=tmpstr2.replace(/\&/g,"\\o");
        var lcompar=compar.toLowerCase();
        if(!pararren[pararren.length-1])
            if((lcompar=='token')||(lcompar=='pc')||(lcompar.indexOf("pc ")==0)||(lcompar.indexOf("token ")==0)) {
                var par1=orgTerning.split(" ");
                if(par1.length>3) {
                    par1.shift();par1.shift();par1.shift();
                    var tmpstr3=par1.join(' ');
                    if((tmpstr3.slice(-1)!="'")&&(tmpstr3.slice(-1)!='"')) tmpstr3+='"';
                    if((tmpstr3[0]!="'")&&(tmpstr3[0]!='"')) tmpstr3='"'+tmpstr3;
                    var par2=tmpstr3.match(new RegExp("(?<=[\"\']).*?(?=[\"\'])", ""));
                    if(Array.isArray(par2)) par2=par2[0];
                    par2=par2.split(',');
                    var MyTokens=TokensToDictionary();

                    for (let e = 0; e < par2.length; e++) {
                        var id=String(par2[e]);
                        if(id in MyTokens) par2[e]=id+':'+MyTokens[id];
                    }
                    compar='__pc'+LZString.compressToEncodedURIComponent(par2.join('\n'))+'__pc';
                } else {
                    compar='__pc'+LZString.compressToEncodedURIComponent(TokenArray.join('\n'))+'__pc';
                }
            } else if((lcompar=='all')||(lcompar=='txt')) {
                var txt='<HTML>\n'+subHTML+'\n</HTML>\n';
                txt+='<SCRIPT>\n'+subSCRIPT+'\n</SCRIPT>\n';
                txt+='<CSS>\n'+subCSS+'\n</CSS>\n';
                txt+=TokenArray.join('\n');;
                txt=LZString.compressToEncodedURIComponent(txt);
        
                compar='__all'+txt+'__all';
            } else if((lcompar=='script')||(lcompar=='js')) {    
                compar='__js'+LZString.compressToEncodedURIComponent(subSCRIPT)+'__js';
            } else if(lcompar=='html') {    
                compar='__html'+LZString.compressToEncodedURIComponent(subHTML)+'__html';
            } else if(lcompar=='css') {    
                compar='__css'+LZString.compressToEncodedURIComponent(subCSS)+'__css';
            }
		if((tmpstr!='')&&(compar!='')&&(bruker!='')) {
		  SendCommand("W","&TO="+tmpstr+"&MSG="+compar,bruker);
		  return true;
		} else return false;



	} else if(lowcom.indexOf("stat")==0){
        resetlastcommand();
        TmpText='<I>';
        var SplittCom=Parameter2Array(lowcom);
        if((SplittCom[0]=="stat")&&(SplittCom[1]=="raw")&&(SplittCom.length==2)) {TmpText+=Stat_Raw_All(0,'');}       // "stat raw" viser alle brukeres raw taringer i den rekkefølge en de ble slått, enkelt terninger
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="raw2")&&(SplittCom.length==2)) {TmpText+=Stat_Raw_All(1,'');}       // "stat raw2" viser alle brukeres raw taringer i den rekkefølge en de ble slått, terning kombinasjoner
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="raw")&&(false==isNaN(SplittCom[2]))) {TmpText+=Stat_Raw_T(0,'',SplittCom[2]);}  // "stat raw X" viser alle brukeres raw taringer av type X (et tall) i den rekkefølge en de ble slått, enkelt terninger
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="raw2")&&(IsDice(SplittCom[2]))) {TmpText+=Stat_Raw_T(1,'',SplittCom[2]);}  // "stat raw X" viser alle brukeres raw taringer av type X (et tall) i den rekkefølge en de ble slått, terning kombinasjoner
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="mean")&&(false==isNaN(SplittCom[2]))) {TmpText+=Stat_Mean_T(0,'',SplittCom[2],0);} // "stat mean X" regner ut snittverdi med 2 decimaller for terninger av type X (et tall) slåt av brukeren
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="mean2")&&(IsDice(SplittCom[2]))) {TmpText+=Stat_Mean_T(1,'',SplittCom[2],0);} // "stat mean X" regner ut snittverdi med 2 decimaller for terningskombinasjoner av type X (ternigns kombinasjon f.eks 2t10) slåt av brukeren
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="mean")&&(SplittCom.length==2)) {TmpText+=Stat_Mean(0,'',0);} // "stat mean" regner ut snittverdER med 2 decimaler for ALLE terninger slåt av brukeren
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="mean2")&&(SplittCom.length==2)) {TmpText+=Stat_Mean(1,'',0);} // "stat mean2" regner ut snittverdER med 2 decimaler for ALLE kombinerte terninger slåt av brukeren
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="median")&&(false==isNaN(SplittCom[2]))) {TmpText+=Stat_Median_T(0,'',SplittCom[2]);} // "stat median X" finner midt verdien eller snittet av de to mitterste verdiene med 2 decimaller for terninger av type X (et tall) slåt av brukeren
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="median2")&&(IsDice(SplittCom[2]))) {TmpText+=Stat_Median_T(1,'',SplittCom[2]);} // "stat median2 X" finner midt verdien eller snittet av de to mitterste verdiene med 2 decimaller for terningskombinasjoner av type X (et tall) slåt av brukeren
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="median")&&(SplittCom.length==2)) {TmpText+=Stat_Median(0,'');} // "stat median" regner ut meidnaer med 2 decimaler for ALLE terninger slåt av brukeren
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="median2")&&(SplittCom.length==2)) {TmpText+=Stat_Median(1,'');} // "stat median2" regner ut meidnaer med 2 decimaler for ALLE terningkombinasjonene slåt av brukeren
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="last")&&(SplittCom.length==2)) {TmpText+=Stat_Mean(1,'',1);} // "stat last" som "stat mean" men bare for det siste slaget
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="on")&&(SplittCom.length==2)) {TmpText+=Stat_Mean(1,'',1); StatON=true;} // "stat on" kj0rere automatisk stat last for ver terning
        else if((SplittCom[0]=="stat")&&(SplittCom[1]=="off")&&(SplittCom.length==2)) {TmpText+='stat off'; StatON=false;} // "stat on" kj0rere automatisk IKKE stat last for ver terning

	    TmpText+='</I>';
        printfineRP(idice);
        return true;
     } else if(lowcom.indexOf("log ")==0){
        var SplittCom=Parameter2Array(lowcom);
        if((SplittCom[0]=="log")&&(SplittCom[1]=="on")&&(SplittCom.length==2)) { LogON=true; add_log('LOG ON'); return true; }
        else if((SplittCom[0]=="log")&&(SplittCom[1]=="off")&&(SplittCom.length==2)) { add_log('LOG OFF'); LogON=false; return true; }
        else if((SplittCom[0]=="log")&&(SplittCom[1]=="clear")&&(SplittCom.length==2)) { ClearLog2(); dawn(); return true; }
        else if((SplittCom[0]=="log")&&(SplittCom[1]=="clean")&&(SplittCom.length==2)) { CleanLog2('data'); return true; }
        else if((SplittCom[0]=="log")&&(SplittCom[1]=="trim")&&(SplittCom.length==2)) { TrimLog2('data'); TrimLog('terning'); return true; }
	    else if((SplittCom[0]=="log")&&(isNumber(SplittCom[1]))&&(SplittCom.length==2)) { SettPrintFineLength(SplittCom[1]); dawn(); return true; }
        else return false;
     }  else if(lowcom.indexOf("buttons ")==0){
        var SplittCom=Parameter2Array(lowcom);
        if((SplittCom[0]=="buttons")&&(SplittCom[1]=="on")&&(SplittCom.length==2)) { buttons('ON'); return true; }
        if((SplittCom[0]=="buttons")&&(SplittCom[1]=="off")&&(SplittCom.length==2)) { buttons('OFF'); return true; }
        else return false;
     }  else if(lowcom.indexOf('push')==0) {
        var SplittCom=Parameter2Array(lowcom);
        var system=Les("system");
        var push_str=null;
		if(SplittCom.length==1) {
           var ldice=parse_Get_oldresults(0,system,bruker);
           var lold_role=ldice[0].replace(/\"/g, '');
      	   push_str=parse_Get_push(0,system,bruker,'');
		} else if(SplittCom.length==2) {
			if(isNumber(SplittCom[1])) {
               var ldice=parse_Get_oldresults(SplittCom[1],system,bruker);
               var lold_role=ldice[0].replace(/\"/g, '');
			   push_str=parse_Get_push(SplittCom[1],system,bruker,'');
			}
		} else if(SplittCom.length>2) {
			if(isNumber(SplittCom[1])) {
               var ldice=parse_Get_oldresults(SplittCom[1],system,bruker);
               var lold_role=ldice[0].replace(/\"/g, '');
               var tmp_SplittCom=[...SplittCom];
               tmp_SplittCom.splice(0,2);
			   push_str=parse_Get_push(SplittCom[1],system,bruker,tmp_SplittCom.join(' '));
			}
		}
		if(push_str) {
		   if(push_str!='') {
              SettRullRP(push_str);
			  return true;
	       } else { return false; }
	    } else { return false; }
    } else if(lowcom.indexOf('fls')==0) {		// File: list directory
        var flsArgs=lowcom.length>3?lowcom.substring(3).trim():'';
        var flsShowAll=false;
        if(flsArgs.indexOf('-a')==0) { flsShowAll=true; flsArgs=flsArgs.substring(2).trim(); }
        var fPath=flsArgs;
        if(fPath && fPath.charAt(0)!='/') fPath=(typeof fCwd!='undefined'&&fCwd?fCwd+'/':'')+fPath;
        else if(!fPath) fPath=(typeof fCwd!='undefined'?fCwd:'');
        if(fPath.charAt(0)=='/') fPath=fPath.substring(1);
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=FLS&path="+encodeURIComponent(fPath)+(flsShowAll?"&showall=1":"")+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) {
            try {
                var items=JSON.parse(req.responseText);
                var html='<B>'+(fPath||'~')+'/</B> ';
                if(flsShowAll) {
                    html+='('+items.length+' items):<BR>';
                    for(var fi=0;fi<items.length;fi++) {
                        var it=items[fi];
                        var dt=it.mtime?it.mtime.substring(0,10):'';
                        var perm=it.perms||'';
                        if(it.name.endsWith('/')) {
                            var fDirAbsPath='/'+(fPath?fPath+'/':'')+it.name.slice(0,-1);
                            html+=perm+'  '+dt+'  <a href="" onclick="SettDice(\'fcd '+fDirAbsPath+'\');return false;" style="color:#44f;">'+it.name+'</a><BR>';
                        } else {
                            var sz=it.size<1024?it.size+'B':it.size<1048576?Math.round(it.size/1024)+'KB':Math.round(it.size/1048576)+'MB';
                            var fFileAbsPath='/'+(fPath?fPath+'/':'')+it.name;
                            html+=perm+'  '+dt+'  '+sz+'  <a href="" onclick="SettDice(\'fdown '+fFileAbsPath+'\');return false;">'+it.name+'</a><BR>';
                        }
                    }
                } else {
                    var names=[];
                    for(var fi=0;fi<items.length;fi++) {
                        var it=items[fi];
                        if(it.name.endsWith('/')) {
                            var fDirAbsPath='/'+(fPath?fPath+'/':'')+it.name.slice(0,-1);
                            names.push('<a href="" onclick="SettDice(\'fcd '+fDirAbsPath+'\');return false;" style="color:#44f;">'+it.name+'</a>');
                        } else {
                            var fFileAbsPath='/'+(fPath?fPath+'/':'')+it.name;
                            names.push('<a href="" onclick="SettDice(\'fdown '+fFileAbsPath+'\');return false;">'+it.name+'</a>');
                        }
                    }
                    html+=names.join(', ')+'<BR>';
                }
                if(extEl) extEl.innerHTML=html+'<BR>'+extEl.innerHTML;
            } catch(e) { if(extEl) extEl.innerHTML='<B>Error parsing response</B><BR>'+extEl.innerHTML; }
        } else {
            if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML;
        }
        return true;
    } else if(lowcom.indexOf('fcd')==0) {		// File: change directory
        var fArg=lowcom.length>3?lowcom.substring(3).trim():'';
        if(typeof fCwd=='undefined') fCwd='';
        var fNewCwd;
        if(!fArg) { fNewCwd=''; }
        else if(fArg=='..') {
            var parts=fCwd.split('/').filter(Boolean);
            parts.pop();
            fNewCwd=parts.join('/');
        } else if(fArg.charAt(0)=='/') { fNewCwd=fArg.substring(1); }
        else { fNewCwd=fCwd?(fCwd+'/'+fArg):fArg; }
        // Validate directory exists on server (skip for home root and ..)
        if(fNewCwd) {
            var playerName=bruker||Les("navn");
            var req=new XMLHttpRequest();
            req.open("GET","/terning.html?kom=FLS&path="+encodeURIComponent(fNewCwd)+"&navn="+encodeURIComponent(playerName),false);
            req.send();
            if(req.status!==200) {
                var extEl=document.getElementById("ext");
                if(extEl) extEl.innerHTML='<B>Error: directory not found: '+fNewCwd+'</B><BR>'+extEl.innerHTML;
                return true;
            }
        }
        fCwd=fNewCwd;
        var extEl=document.getElementById("ext");
        if(extEl) extEl.innerHTML='<B>~/'+(fCwd||'')+'</B><BR>'+extEl.innerHTML;
        return true;
    } else if(lowcom=='fpwd') {		// File: print working directory
        if(typeof fCwd=='undefined') fCwd='';
        var extEl=document.getElementById("ext");
        if(extEl) extEl.innerHTML='<B>~/'+(fCwd||'')+'</B><BR>'+extEl.innerHTML;
        return true;
    } else if(lowcom.indexOf('fmkdir ')==0) {		// File: create directory
        var fDirName=lowcom.substring(7).trim();
        if(typeof fCwd=='undefined') fCwd='';
        var fFullPath=fCwd?(fCwd+'/'+fDirName):fDirName;
        if(fDirName.charAt(0)=='/') fFullPath=fDirName.substring(1);
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=FMKDIR&path="+encodeURIComponent(fFullPath)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) { if(extEl) extEl.innerHTML='<B>Created: '+fFullPath+'</B><BR>'+extEl.innerHTML; }
        else { if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML; }
        return true;
    } else if(lowcom.indexOf('frm ')==0 && lowcom.indexOf('frmdir')==-1) {		// File: delete file
        var fFileName=lowcom.substring(4).trim();
        if(typeof fCwd=='undefined') fCwd='';
        var fFullPath=fCwd?(fCwd+'/'+fFileName):fFileName;
        if(fFileName.charAt(0)=='/') fFullPath=fFileName.substring(1);
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=FRM&path="+encodeURIComponent(fFullPath)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) { if(extEl) extEl.innerHTML='<B>Deleted: '+fFullPath+'</B><BR>'+extEl.innerHTML; }
        else { if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML; }
        return true;
    } else if(lowcom.indexOf('frmdir ')==0) {		// File: remove directory
        var fDirName=lowcom.substring(7).trim();
        if(typeof fCwd=='undefined') fCwd='';
        var fFullPath=fCwd?(fCwd+'/'+fDirName):fDirName;
        if(fDirName.charAt(0)=='/') fFullPath=fDirName.substring(1);
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=FRMDIR&path="+encodeURIComponent(fFullPath)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) { if(extEl) extEl.innerHTML='<B>Removed: '+fFullPath+'/</B><BR>'+extEl.innerHTML; }
        else { if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML; }
        return true;
    } else if(lowcom=='fup' || lowcom=='fup raw') {		// File: upload
        var fRaw=(lowcom=='fup raw');
        if(typeof fCwd=='undefined') fCwd='';
        var fInput=document.createElement('input');
        fInput.type='file';
        fInput.multiple=true;
        fInput.onchange=function() {
            var files=fInput.files;
            if(!files||files.length==0) return;
            var extEl=document.getElementById("ext");
            for(var fi=0;fi<files.length;fi++) {
                (function(file) {
                    var doCompress=(!fRaw && typeof brotliAvailable=='function' && brotliAvailable());
                    if(doCompress) {
                        // Brotli: read into array, compress, upload as blob
                        var reader=new FileReader();
                        reader.onload=function(e) {
                            var data=new Uint8Array(e.target.result);
                            var compressed=false;
                            try { data=brotliCompress(data); compressed=true; }
                            catch(ex) { console.warn('[fup] Brotli failed, uploading raw:',ex); }
                            var blob=new Blob([data],{type:'application/octet-stream'});
                            var playerName=bruker||Les("navn");
                            var fd=new FormData();
                            fd.append('file',blob,file.name);
                            fd.append('path',fCwd||'');
                            if(compressed) fd.append('compressed','1');
                            var req=new XMLHttpRequest();
                            req.open("POST","/api/fupload?navn="+encodeURIComponent(playerName),false);
                            req.send(fd);
                            if(extEl) {
                                if(req.status===200) extEl.innerHTML='<B>'+req.responseText+'</B><BR>'+extEl.innerHTML;
                                else extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML;
                            }
                        };
                        reader.readAsArrayBuffer(file);
                    } else {
                        // Raw upload — send file directly, no base64
                        var playerName=bruker||Les("navn");
                        var fd=new FormData();
                        fd.append('file',file);
                        fd.append('path',fCwd||'');
                        var req=new XMLHttpRequest();
                        req.open("POST","/api/fupload?navn="+encodeURIComponent(playerName),false);
                        req.send(fd);
                        if(extEl) {
                            if(req.status===200) extEl.innerHTML='<B>'+req.responseText+'</B><BR>'+extEl.innerHTML;
                            else extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML;
                        }
                    }
                })(files[fi]);
            }
        };
        fInput.click();
        return true;
    } else if(lowcom.indexOf('fdown ')==0) {		// File: download
        var fRawDl=lowcom.indexOf('fdown raw ')==0;
        var fFileName=fRawDl?lowcom.substring(10).trim():lowcom.substring(6).trim();
        if(typeof fCwd=='undefined') fCwd='';
        var fFullPath=fCwd?(fCwd+'/'+fFileName):fFileName;
        if(fFileName.charAt(0)=='/') fFullPath=fFileName.substring(1);
        var decompFlag=fRawDl?'0':'1';
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=FDOWNLOAD&path="+encodeURIComponent(fFullPath)+"&decompress="+decompFlag+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        if(req.status===200) {
            try {
                var resp=JSON.parse(req.responseText);
                var raw=atob(resp.content);
                var bytes=new Uint8Array(raw.length);
                for(var bi=0;bi<raw.length;bi++) bytes[bi]=raw.charCodeAt(bi);
                // If client-side decompression requested for .br files
                if(!fRawDl && fFileName.endsWith('.br') && typeof brotliAvailable=='function' && brotliAvailable()) {
                    try { bytes=brotliDecompress(bytes); }
                    catch(ex) { console.warn('[fdown] Client decompress failed:',ex); }
                }
                var blob=new Blob([bytes]);
                var a=document.createElement('a');
                a.href=URL.createObjectURL(blob);
                a.download=resp.filename;
                a.click();
                URL.revokeObjectURL(a.href);
                var extEl=document.getElementById("ext");
                if(extEl) extEl.innerHTML='<B>Downloaded: '+resp.filename+' ('+resp.size+' bytes)</B><BR>'+extEl.innerHTML;
            } catch(e) {
                var extEl=document.getElementById("ext");
                if(extEl) extEl.innerHTML='<B>Error parsing download</B><BR>'+extEl.innerHTML;
            }
        } else {
            var extEl=document.getElementById("ext");
            if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML;
        }
        return true;
    } else if(lowcom.indexOf('fmv ')==0) {		// File: move/rename
        var fArgs=lowcom.substring(4).trim().split(/\s+/);
        if(fArgs.length<2) {
            var extEl=document.getElementById("ext");
            if(extEl) extEl.innerHTML='<B>Usage: fmv &lt;src&gt; &lt;dst&gt;</B><BR>'+extEl.innerHTML;
            return true;
        }
        if(typeof fCwd=='undefined') fCwd='';
        var fSrc=fArgs[0].charAt(0)=='/'?fArgs[0].substring(1):(fCwd?(fCwd+'/'+fArgs[0]):fArgs[0]);
        var fDst=fArgs[1].charAt(0)=='/'?fArgs[1].substring(1):(fCwd?(fCwd+'/'+fArgs[1]):fArgs[1]);
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=FMV&src="+encodeURIComponent(fSrc)+"&dst="+encodeURIComponent(fDst)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) { if(extEl) extEl.innerHTML='<B>Moved: '+fSrc+' -> '+fDst+'</B><BR>'+extEl.innerHTML; }
        else { if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML; }
        return true;
    } else if(lowcom.indexOf('fcp ')==0) {		// File: copy
        var fArgs=lowcom.substring(4).trim().split(/\s+/);
        if(fArgs.length<2) {
            var extEl=document.getElementById("ext");
            if(extEl) extEl.innerHTML='<B>Usage: fcp &lt;src&gt; &lt;dst&gt;</B><BR>'+extEl.innerHTML;
            return true;
        }
        if(typeof fCwd=='undefined') fCwd='';
        var fSrc=fArgs[0].charAt(0)=='/'?fArgs[0].substring(1):(fCwd?(fCwd+'/'+fArgs[0]):fArgs[0]);
        var fDst=fArgs[1].charAt(0)=='/'?fArgs[1].substring(1):(fCwd?(fCwd+'/'+fArgs[1]):fArgs[1]);
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=FCP&src="+encodeURIComponent(fSrc)+"&dst="+encodeURIComponent(fDst)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) { if(extEl) extEl.innerHTML='<B>Copied: '+fSrc+' -> '+fDst+'</B><BR>'+extEl.innerHTML; }
        else { if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML; }
        return true;
    } else if(lowcom.indexOf('fln ')==0) {		// File: create symbolic link
        var fArgs=lowcom.substring(4).trim().split(/\s+/);
        if(fArgs.length<2) {
            var extEl=document.getElementById("ext");
            if(extEl) extEl.innerHTML='<B>Usage: fln &lt;target&gt; &lt;link&gt;</B><BR>'+extEl.innerHTML;
            return true;
        }
        if(typeof fCwd=='undefined') fCwd='';
        var fTarget=fArgs[0].charAt(0)=='/'?fArgs[0].substring(1):(fCwd?(fCwd+'/'+fArgs[0]):fArgs[0]);
        var fLink=fArgs[1].charAt(0)=='/'?fArgs[1].substring(1):(fCwd?(fCwd+'/'+fArgs[1]):fArgs[1]);
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=FLN&target="+encodeURIComponent(fTarget)+"&link="+encodeURIComponent(fLink)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) { if(extEl) extEl.innerHTML='<B>Created symlink: '+fLink+' -> '+fTarget+'</B><BR>'+extEl.innerHTML; }
        else { if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML; }
        return true;
    } else if(lowcom.indexOf('fcat ')==0) {		// File: view text file
        var fFileName=lowcom.substring(5).trim();
        if(typeof fCwd=='undefined') fCwd='';
        var fFullPath=fCwd?(fCwd+'/'+fFileName):fFileName;
        if(fFileName.charAt(0)=='/') fFullPath=fFileName.substring(1);
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=FCAT&path="+encodeURIComponent(fFullPath)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) {
            var escaped=req.responseText.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\n/g,'<BR>');
            if(extEl) extEl.innerHTML='<B>'+fFileName+':</B><BR><pre>'+escaped+'</pre><BR>'+extEl.innerHTML;
        } else {
            if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML;
        }
        return true;
    } else if(lowcom.indexOf('chmod ')==0) {		// File: change permissions
        var chmodArgs=lowcom.substring(6).trim().split(/\s+/);
        if(chmodArgs.length<2) { var extEl=document.getElementById("ext"); if(extEl) extEl.innerHTML='<B>Usage: chmod &lt;mode&gt; &lt;path&gt;</B><BR>'+extEl.innerHTML; return true; }
        var chmodMode=chmodArgs[0];
        var chmodFile=chmodArgs.slice(1).join(' ');
        if(typeof fCwd=='undefined') fCwd='';
        var chmodPath=chmodFile.charAt(0)=='/'?chmodFile.substring(1):(chmodFile.charAt(0)=='~'?chmodFile:(fCwd?(fCwd+'/'+chmodFile):chmodFile));
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=FCHMOD&mode="+encodeURIComponent(chmodMode)+"&path="+encodeURIComponent(chmodPath)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) { if(extEl) extEl.innerHTML='<B>'+req.responseText+'</B><BR>'+extEl.innerHTML; }
        else { if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML; }
        return true;
    } else if(lowcom.indexOf('chown ')==0) {		// File: change owner
        var chownArgs=lowcom.substring(6).trim().split(/\s+/);
        if(chownArgs.length<2) { var extEl=document.getElementById("ext"); if(extEl) extEl.innerHTML='<B>Usage: chown &lt;owner[:group]&gt; &lt;path&gt;</B><BR>'+extEl.innerHTML; return true; }
        var chownOwner=chownArgs[0];
        var chownFile=chownArgs.slice(1).join(' ');
        if(typeof fCwd=='undefined') fCwd='';
        var chownPath=chownFile.charAt(0)=='/'?chownFile.substring(1):(chownFile.charAt(0)=='~'?chownFile:(fCwd?(fCwd+'/'+chownFile):chownFile));
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=FCHOWN&owner="+encodeURIComponent(chownOwner)+"&path="+encodeURIComponent(chownPath)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) { if(extEl) extEl.innerHTML='<B>'+req.responseText+'</B><BR>'+extEl.innerHTML; }
        else { if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML; }
        return true;
    } else if(lowcom.indexOf('chgrp ')==0) {		// File: change group
        var chgrpArgs=lowcom.substring(6).trim().split(/\s+/);
        if(chgrpArgs.length<2) { var extEl=document.getElementById("ext"); if(extEl) extEl.innerHTML='<B>Usage: chgrp &lt;group&gt; &lt;path&gt;</B><BR>'+extEl.innerHTML; return true; }
        var chgrpGroup=chgrpArgs[0];
        var chgrpFile=chgrpArgs.slice(1).join(' ');
        if(typeof fCwd=='undefined') fCwd='';
        var chgrpPath=chgrpFile.charAt(0)=='/'?chgrpFile.substring(1):(chgrpFile.charAt(0)=='~'?chgrpFile:(fCwd?(fCwd+'/'+chgrpFile):chgrpFile));
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=FCHGRP&group="+encodeURIComponent(chgrpGroup)+"&path="+encodeURIComponent(chgrpPath)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) { if(extEl) extEl.innerHTML='<B>'+req.responseText+'</B><BR>'+extEl.innerHTML; }
        else { if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML; }
        return true;
    } else if(lowcom.indexOf('groupadd ')==0) {		// Groups: create group
        var grpName=lowcom.substring(9).trim();
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=GROUPADD&name="+encodeURIComponent(grpName)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) { if(extEl) extEl.innerHTML='<B>'+req.responseText+'</B><BR>'+extEl.innerHTML; }
        else { if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML; }
        return true;
    } else if(lowcom.indexOf('groupdel ')==0) {		// Groups: delete group
        var grpName=lowcom.substring(9).trim();
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=GROUPDEL&name="+encodeURIComponent(grpName)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) { if(extEl) extEl.innerHTML='<B>'+req.responseText+'</B><BR>'+extEl.innerHTML; }
        else { if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML; }
        return true;
    } else if(lowcom.indexOf('groupmod ')==0) {		// Groups: add/remove member
        var gmArgs=lowcom.substring(9).trim().split(/\s+/);
        if(gmArgs.length<3) { var extEl=document.getElementById("ext"); if(extEl) extEl.innerHTML='<B>Usage: groupmod &lt;group&gt; add|remove &lt;user&gt;</B><BR>'+extEl.innerHTML; return true; }
        var gmName=gmArgs[0], gmAction=gmArgs[1], gmUser=gmArgs[2];
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=GROUPMOD&name="+encodeURIComponent(gmName)+"&action="+encodeURIComponent(gmAction)+"&user="+encodeURIComponent(gmUser)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) { if(extEl) extEl.innerHTML='<B>'+req.responseText+'</B><BR>'+extEl.innerHTML; }
        else { if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML; }
        return true;
    } else if(lowcom.indexOf('groups')==0) {		// Groups: list groups
        var grpUser=lowcom.length>6?lowcom.substring(6).trim():'';
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        var grpUrl="/terning.html?kom=GROUPS&navn="+encodeURIComponent(playerName);
        if(grpUser) grpUrl+="&user="+encodeURIComponent(grpUser);
        req.open("GET",grpUrl,false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200) { if(extEl) extEl.innerHTML='<B>'+req.responseText.replace(/\n/g,'<BR>')+'</B><BR>'+extEl.innerHTML; }
        else { if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML; }
        return true;
    } else if(lowcom=='import list') {		// List saved exports for current system
        var system=Les("system");
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=IMPORTLIST&system="+system+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        var extEl=document.getElementById("ext");
        if(req.status===200 && req.responseText) {
            var files=req.responseText.split(",");
            var html='<B>Saved exports ('+files.length+'):</B><BR>';
            for(var i=0;i<files.length;i++) {
                html+='<a href="" onclick="SettDice(\'import '+files[i]+'\');return false;">'+files[i]+'</a><BR>';
            }
            if(extEl) extEl.innerHTML=html+'<BR>'+extEl.innerHTML;
        } else {
            if(extEl) extEl.innerHTML='<B>No saved exports for this system</B><BR>'+extEl.innerHTML;
        }
        return true;
    } else if(lowcom.indexOf('import ')==0) {		// Import a saved export file
        var impFilename=lowcom.substring(7).trim();
        var system=Les("system");
        var playerName=bruker||Les("navn");
        var req=new XMLHttpRequest();
        req.open("GET","/terning.html?kom=IMPORTLOAD&system="+system+"&filename="+encodeURIComponent(impFilename)+"&navn="+encodeURIComponent(playerName),false);
        req.send();
        if(req.status===200) {
            var extMatch=impFilename.match(/\.\w+$/);
            var filetype=extMatch?extMatch[0]:'.txt';
            Save_Token_Edit(req.responseText,filetype,false);
            location.reload();
        } else {
            var extEl=document.getElementById("ext");
            if(extEl) extEl.innerHTML='<B>Error: '+req.responseText+'</B><BR>'+extEl.innerHTML;
        }
        return true;
    } else if(lowcom.indexOf('export save')==0) {		// Save export to WebDAV storage
        var SplittCom=Parameter2Array(lowcom);
        var system=Les("system");
        var export_type='txt';
        if(SplittCom.length==3) {
            var par1=SplittCom[2].toLowerCase();
            var legal=['txt', 'js','css','token','html','ztxt', 'zjs','zcss','ztoken','zhtml'];
            if(par1=='all') par1='txt';
            if(par1=='zall') par1='ztxt';
            if(par1=='style') par1='css';
            if(par1=='zstyle') par1='zcss';
            if(par1=='script') par1='js';
            if(par1=='zscript') par1='zjs';
            if(par1=='pc') par1='token';
            if(par1=='zpc') par1='ztoken';
            if(legal.includes(par1)) export_type=par1;
        }
        var result = token_export_save(export_type, system);
        var extEl = document.getElementById("ext");
        if(result.status === 200) {
            if(extEl) extEl.innerHTML = '<B>'+result.responseText+'</B><BR>' + extEl.innerHTML;
        } else {
            if(extEl) extEl.innerHTML = '<B>Error: '+result.responseText+'</B><BR>' + extEl.innerHTML;
        }
        return true;
    } else if(lowcom.indexOf('export')==0) {
        var SplittCom=Parameter2Array(lowcom);
        var system=Les("system");
        var export_type='txt';
		if(SplittCom.length==2) {       // export
            var par1=SplittCom[1].toLowerCase();
            var legal=['txt', 'js','css','token','html','ztxt', 'zjs','zcss','ztoken','zhtml'];
            if(par1=='all') par1='txt';
            if(par1=='zall') par1='ztxt';
            if(par1=='style') par1='css';
            if(par1=='zstyle') par1='zcss';
            if(par1=='script') par1='js';
            if(par1=='zscript') par1='zjs';
            if(par1=='pc') par1='token';
            if(par1=='zpc') par1='ztoken';
            if(legal.includes(par1)) export_type=par1;
        }
        token_export(export_type);
        return true;
    } else if(lowcom.indexOf('pull')==0) {
        var SplittCom=Parameter2Array(lowcom);
        if(SplittCom.length>1) {
            var par1=SplittCom[1].toLowerCase();
            var par2='1';
            if(SplittCom.length>2) { 
                par2=SplittCom[2].toLowerCase();
            }
            SendCommand("C","&par=G&name="+par1+"&card="+par2,bruker);
            return true;
        }
    } else if(lowcom.indexOf('return')==0) {
        var SplittCom=Parameter2Array(lowcom);
        if(SplittCom.length>2) {
            var par1=SplittCom[1].toLowerCase();
            var par2='';
            for(t=2;t<SplittCom.length;t++) {
                par2+=SplittCom[t].toLowerCase();
                if(t<(SplittCom.length-1)) par2+=',';
            }
            SendCommand("C","&par=P&name="+par1+"&card="+par2,bruker);
            return true;
        }
    } else if(lowcom.indexOf('ls')==0) {
        var SplittCom=Parameter2Array(lowcom);
        var par1='';
        if(SplittCom.length>1) { par1=SplittCom[1].toLowerCase(); }
        SendCommand("C","&par=L&name="+par1,bruker);
        return true;
    } else if(lowcom=="quota"){		// Player: Show own disk quota
		var playerName = bruker || Les("navn");
		var req = new XMLHttpRequest();
		req.open("GET", "/terning.html?kom=QUOTA&QUOTAkom=get&navn="+encodeURIComponent(playerName), false);
		req.send();
		var extEl = document.getElementById("ext");
		if(req.status === 200) {
			var qp = req.responseText.split(",");
			if(qp.length >= 3) {
				var qused = parseInt(qp[0]);
				var qlimit = parseInt(qp[1]);
				var qavail = parseInt(qp[2]);
				var qpct = qlimit > 0 ? Math.round(qused / qlimit * 100) : 0;
				if(extEl) extEl.innerHTML = '<B>Disk:</B> '+formatQuotaBytes(qused)+' brukt av '+formatQuotaBytes(qlimit)+' ('+qpct+'%, '+formatQuotaBytes(qavail)+' ledig)<BR>';
			} else {
				if(extEl) extEl.innerHTML = '<B>'+req.responseText+'</B><BR>';
			}
		} else {
			if(extEl) extEl.innerHTML = '<B>Error: '+req.responseText+'</B><BR>';
		}
		return true;
    } else if(lowcom.indexOf("entropy")==0) {		// Player: Audio entropy status/meter
        var action = "status";
        if(lowcom.indexOf("entropy meter stop")==0 || lowcom.indexOf("entropy meterstop")==0) {
            action = "meter stop";
        } else if(lowcom.indexOf("entropy meter")==0) {
            action = "meter";
        } else if(lowcom.indexOf("entropy status")==0 || lowcom=="entropy") {
            action = "status";
        }
        var playerName = bruker || Les("navn");  // Capture for closure
        var url = "/terning.html?kom=ENTROPY&navn="+encodeURIComponent(playerName)+"&action="+encodeURIComponent(action);
        var xmlhttp = new XMLHttpRequest();
        xmlhttp.open("GET", url, true);
        xmlhttp.onreadystatechange = function() {
            if(xmlhttp.readyState == 4) {
                if(action == "meter") {
                    // Start polling who to get meter display
                    if(typeof entropyMeterInterval !== 'undefined' && entropyMeterInterval) {
                        clearInterval(entropyMeterInterval);
                    }
                    entropyMeterInterval = setInterval(function() { SendCommand("U","",playerName); }, 300);
                } else if(action == "meter stop" || action == "meterstop") {
                    // Stop meter polling and restore normal log display
                    if(typeof entropyMeterInterval !== 'undefined' && entropyMeterInterval) {
                        clearInterval(entropyMeterInterval);
                        entropyMeterInterval = null;
                    }
                    // Redraw the dice log
                    printfineRP(idice);
                }
            }
        };
        xmlhttp.send(null);
        return true;
    } else return false;
}
var entropyMeterInterval = null;
function buttons(On_Off) {
    var system=Les("system");
    if(On_Off=='ON') {
        SetInnerHTML("hjelp_token","<A HREF=\"\" OnClick=\"javascript:mousecut(20);return false;\">+</a> <A HREF=\"\" OnClick=\"javascript:mousecut(21);return false;\">-</a> <A HREF=\"\" OnClick=\"javascript:mousecut(22);return false;\">/</a> <A HREF=\"\" OnClick=\"javascript:mousecut(23);return false;\">*</a> <A HREF=\"\" OnClick=\"javascript:mousecut(24);return false;\">=</a> <A HREF=\"\" OnClick=\"javascript:ShowHelp('token');return false;\">?</a> <A HREF=\"\" OnClick=\"javascript:mousecut(25);return false;\">[DEL]</a> <A HREF=\"\" OnClick=\"javascript:mousecut(26);return false;\">[ENT]</a>");
        SetInnerHTML("hjelp_token","<A HREF=\"\" OnClick=\"javascript:mousecut(20);return false;\">+</a> <A HREF=\"\" OnClick=\"javascript:mousecut(21);return false;\">-</a> <A HREF=\"\" OnClick=\"javascript:mousecut(22);return false;\">/</a> <A HREF=\"\" OnClick=\"javascript:mousecut(23);return false;\">*</a> <A HREF=\"\" OnClick=\"javascript:mousecut(24);return false;\">=</a> <A HREF=\"\" OnClick=\"javascript:ShowHelp('token');return false;\">?</a> <A HREF=\"\" OnClick=\"javascript:mousecut(25);return false;\">[DEL]</a> <A HREF=\"\" OnClick=\"javascript:mousecut(26);return false;\">[ENT]</a>");
        SetInnerHTML("hjelp_terning","<A HREF=\"\" OnClick=\"javascript:mousecut(30);return false;\">&laquo;</a> <A HREF=\"\" OnClick=\"javascript:mousecut(31);return false;\">&raquo;</a> <A HREF=\"\" OnClick=\"javascript:ShowHelp('terning');return false;\">?</a> <A HREF=\"\" OnClick=\"javascript:mousecut(32);return false;\">[INS]</a> <A HREF=\"\" OnClick=\"javascript:mousecut(33);return false;\">[ENT]</a>");
        SetInnerHTML("hjelp_target",'');
        if(LesType("navn")!="hidden") {
            SetInnerHTML("hjelp_navn","<A HREF=\"\" OnClick=\"javascript:mousecut(10);return false;\">&laquo;</a> <A HREF=\"\" OnClick=\"javascript:mousecut(11);return false;\">&raquo;</a> <A HREF=\"\" OnClick=\"javascript:ShowHelp('navn');return false;\">?</a>");
        }
    } else {
        SetInnerHTML("hjelp_token",'');
        SetInnerHTML("hjelp_terning",'');
        SetInnerHTML("hjelp_target",'');
        SetInnerHTML("hjelp_navn",'');
    }
}
function mousecut(typ) {
    var lD=Les('terning');
    var tokenIdx=Les("token");
    var tmptoken=GetToken(TokenArray[tokenIdx]);
    var count=GetLogCount('navn');

    switch(typ) {
        case 11:    // Name up
            if(LogPosUser==-1){ LogPosUser=count; }
            if(LogPosUser<0) { LogPosUser=0; }
            if(LogPosUser<count){
                LogPosUser++;
                SettNavn(GetLog('navn',LogPosUser));
            }
            break;
        case 10:    // Name down
            if(LogPosUser==-1){ LogPosUser=count; }
            if(LogPosUser<1) { LogPosUser=1; }
            if((LogPosUser<=count)&&(LogPosUser>0)){
                LogPosUser--;
                SettNavn(GetLog('navn',LogPosUser));
            }
            break;
        case 20:    // Token +
            if((tokenIdx<TokenArray.length)&&(tokenIdx>-1)&&(tokenIdx!=null)){
                if(lD!=''){tmptoken=lD+'+'+tmptoken;}
                if(tmptoken!=undefined){ SettDice(tmptoken); }
            }
            break;
        case 21:    // Token -
            if((tokenIdx<TokenArray.length)&&(tokenIdx>-1)&&(tokenIdx!=null)){
                tmptoken=lD+'-'+tmptoken;
                if(tmptoken!=undefined){ SettDice(tmptoken); }
            }
            break;
        case 22:    // Token /
            if((tokenIdx<TokenArray.length)&&(tokenIdx>-1)&&(tokenIdx!=null)){
                if(lD!=''){tmptoken=lD+'/'+tmptoken;}
                if(tmptoken!=undefined){ SettDice(tmptoken); }
            }
            break;
        case 23:    // Token *
            if((tokenIdx<TokenArray.length)&&(tokenIdx>-1)&&(tokenIdx!=null)){
                if(lD!=''){tmptoken=lD+'*'+tmptoken;}
                if(tmptoken!=undefined){ SettDice(tmptoken); }
            }
            break;
        case 24:    // Token =
            if((tokenIdx<TokenArray.length)&&(tokenIdx>-1)&&(tokenIdx!=null)){
                if(tmptoken!=undefined){ SettDice(TokenArray[tokenIdx]); }
            }
            break;
        case 25:    // Token DEL
            var lD=Les('terning');
            var tokenIdx=Les("token");
            var tmptoken=GetToken(TokenArray[tokenIdx]);
            SettDice(tmptoken+':');
            RunTokens();
            SettDice(lD);
            break;
        case 26:    // Token ETR
            if(lD==''){
                if((tokenIdx<TokenArray.length)&&(tokenIdx>-1)&&(tokenIdx!=null)){
                    if(tmptoken!=undefined){ SettDice(tmptoken); }
                }
            }
            LogPos=-1;
            resetlastcommand();
            //RunTokens();
            mousecut(33);
            break;
        case 31:    // Terning Up
            var count=GetLogCount('terning');
            if(LogPos==-1){ LogPos=count; }
            if(LogPos<0) { LogPos=0; }
            if(LogPos<count){
                LogPos++;
                SettDice(GetLog('terning',LogPos));
            }
            break;
        case 30:    // Terning Down
            var count=GetLogCount('terning');
            if(LogPos==-1){ LogPos=count; }
            if(LogPos<1) { LogPos=1; }
            if((LogPos<=count)&&(LogPos>0)){
                SettDice(GetLog('terning',LogPos));
                LogPos--;
            }
            break;
        case 32:    // Terning INS
            var lD=Les('terning');
            if(lD==''){
                Show_Token_Edit();
            } else {
                var lsys=Les('system');
                AddLog('terning',lD,lsys);
                ModToken(lsys,lD)
                SettDice('');
            }
            break;
        case 33:    // Terning ENT
            EnterDice();
            break;
    }
}
function RPrull() {
     tt_in_use=false;
     terning=Les("terning");
     system=Les("system");
     bruker=Les("navn");
     if((system==5)||(system==6)||(system==7)){
             target=Les("target");
             if(target=='0') { target=''; }
     }else{
          target=6;
     }
     kanrull=true;
     if(bruker==""){
             kanrull=false;
             alert("Fyll in navn på RP.");
     }
     if((system==6)||(system==7)){
             if((target>10)||(target<2)||(isNaN(Number(target)))){
                     alert("Target nr. må ikke være mindre enn 2 eller større enn 10.");
                     kanrull=false;
             }
     }
     if(runcommand(terning,system,bruker)) { kanrull=false; }												// If there is an command in the dice information, process it and return true, else return false.

     if(kanrull) GetHTMLterningRP(system,bruker,terning,target);
}
function alphanumeric(inputtxt) {
    if((inputtxt=='+')&&(inputtxt=='-')){
        return true;
    } else {
        var letterNumber = /^[0-9a-zA-Z]+$/;
        if((inputtxt.match(letterNumber))) {
            return true;
        } else {
            return false;
        }
    }
}
function isDel(e) {
    var keynum

    if(window.event){
        keynum = e.keyCode;
    }else if(e.which){
        keynum = e.which;
    }

    // f1= 112
    //insert ==45
    if (keynum==45) {   // insert
        var lD=Les('terning');
        if (lD=='') {
            Show_Token_Edit();
        } else  {
            var lsys=Les('system');
            AddLog('terning',lD,lsys);
            ModToken(lsys,lD);
            SettDice('');
            tfocus_terning=setTimeout(function() { document.getElementById('terning').focus(); },100);
        }
    }
}
function EnterDice() {
        var lD=Les('terning');
        var lsys=Les('system');
        var TmpArray=new Array;
        orgTerning=lD;

        AddLog('terning',lD,lsys);

        var TokenClear=DelToken(lsys,lD);
        var lDToken=GetToken(lD);
        if(lDToken!='') {
            if(TokenClear==false){ AddToken(lsys,lD); }
        } else {
            var TokenIdx=TokenArrayName.indexOf(lD);
            if(TokenIdx>-1){
                if(TokenArrayName[TokenIdx]==lD){
                    SettDice(TokenArray[TokenIdx]);
                }
            } else {
                var t;
                var strtsearch=0;
                var OKhit=false;
                var maxtokens;
                var tmptoken;
                var TmpStr1;
                var TmpStr2;
						var tmpTokenCnt=TokenArray.length;
                for(t=0;t<TokenArrayName.length;t++){
                    tmptoken=TokenArrayName[t];
                    maxtokens=100;
                    while((strtsearch=lD.indexOf(tmptoken,strtsearch))>-1){
                        OKhit=false;
                        if(strtsearch==0) {OKhit=true;}
                        else if(alphanumeric(lD[strtsearch-1])==false&&(lD[strtsearch-1]!='"')&&(lD[strtsearch-1]!="\'")) {OKhit=true;}

                        if(OKhit==true){
                            if((strtsearch+tmptoken.length)<lD.length) {
                                if(alphanumeric(lD[strtsearch+tmptoken.length])==true||(lD[strtsearch+tmptoken.length]=='"')||(lD[strtsearch+tmptoken.length]=="\'")) {OKhit=false;}
                            }
                        }
                        if((OKhit)&&(strtsearch>-1)) {
                            TmpStr1=GetToken(TokenArray[t]);
							 TmpStr2=processSuperToken(GetTokenEnd(TokenArray[t]));
							  if(Null_Token(TmpStr2)==false) {
									lD=lD.slice(0,strtsearch)+'\"'+TmpStr1+'\"('+TmpStr2+')'+lD.slice(strtsearch+tmptoken.length)
							  } else {
									if((lD[strtsearch-1]=='+')||(lD[strtsearch-1]=='-')) {
										lD=lD.slice(0,strtsearch-1)+lD.slice(strtsearch+tmptoken.length);
									} else if((lD[strtsearch+tmptoken.length]=='+')||(lD[strtsearch+tmptoken.length]=='-')) {
										lD=lD.slice(0,strtsearch)+lD.slice(strtsearch+tmptoken.length+1);
									} else {
										lD=lD.slice(0,strtsearch)+'0'+lD.slice(strtsearch+tmptoken.length);
									}
							  }
                            strtsearch=strtsearch+2+TmpStr1.length+TmpStr2.length;
                        }
                        if((maxtokens--)<0) {strtsearch=lD.length+1;}
                    }
                }
						ResetProcessSuperToken(tmpTokenCnt);
                SettDice(lD);
            }
        }
        LogPos=-1;
        if(TokenClear==false) {
            resetlastcommand();
			SettDice(RecurseTokens(lD));
            if(((lsys==11)||(lsys==10)||(lsys==9)||(lsys==8))&&(lDToken!='')) {
                SettDice(lDToken);
                EnterDice();
            } else {
                RPrull();
            }
            if(Les('system')==5) { SettTarget(''); }
        }
        SettDice('');
        if(navigator.appVersion.indexOf("Android")==-1) {
            setVisible("hidden");
        }

        posi = -1;
        if(window.input) {
            oldins = input;
        }
        FillSuggestList(lsys);
}
function ctrlhandle(e) {
// Hånterer CTRL-F1, CTRL-pilopp og CTRL-pilned
// for ternings feltet, onkeyup event.
	if(e.ctrlKey) {
		if(e.key=='F1') ShowHelp('terning');							// Vis hjelp for terningsfeltet.
		else if(e.key=='ArrowUp') mousecut(30);							// Vis forge terningsslag i terningsfeltet.
		else if(e.key=='ArrowDown') mousecut(31);						// Vis neste terningsslag i terningsfeltet.
	}
}
function ctrlhandleToken(e) {
// Hånterer CTRL-F1
// for token feltet, onkeyup event.
	if(e.ctrlKey&&(e.key=='F1')) ShowHelp('token');						// Vis hjelp for tokenfeltet.
}
function ctrlhandleUser(e) {
// Hånterer CTRL-F1, CTRL-pilopp og CTRL-pilned
// for Navn feltet, onkeyup event.
	if(e.ctrlKey) {
		if(e.key=='F1') ShowHelp('navn');								// Vis hjelp for navnfeltet.
		else if(e.key=='ArrowUp') mousecut(10);							// Vis forge navn i navnfeltet.
		else if(e.key=='ArrowDown') mousecut(11);						// Vis neste navn i navnfeltet.
	}
}
function ctrlhandleSystem(e) {
// Hånterer CTRL-F1
// for token feltet, onkeyup event.
	if(e.ctrlKey&&(e.key=='F1')) ShowHelp('system');					// Vis hjelp for systemsfeltet.
}
function ctrlhandleFortunePoint(e) {
// Hånterer CTRL-F1
// for FP feltet, onkeyup event.
	if(e.ctrlKey&&(e.key=='F1')) ShowHelp('FP_type');					// Vis hjelp for FP feltet.
}
function ctrlhandleTarget(e) {
// Hånterer CTRL-F1
// for target feltet, onkeyup event.
	if(e.ctrlKey&&(e.key=='F1')) ShowHelp('target');					// Vis hjelp for targetfeltet.
}
function isEnter(e) {
	SuperWatchdog();
	var keynum

	if(window.event){
		keynum=e.keyCode;
	}else if(e.which){
		keynum=e.which;
	}

	if((keynum==13)&&(LesEnableInput("terning")==true)) {
        EnterDice();
        tfocus_terning=setTimeout(function() { document.getElementById('terning').focus(); },100);
	}

	return false;
}
function goSL() {
     place=window.location.toString();
     if(mdvcversion==null) {
        nyplace=place.replace(/8081.*/g,"8082/?kom=SL");
     } else {
        nyplace=place.replace(/8081.*/g,"8082/?kom=SL&mdvcversion="+mdvcversion);
     }
     location.href = nyplace;
}
function browser_ID() {
	var bName='';
	var bVersion='';
	if (navigator.userAgent.indexOf("MDVC")>-1){ //test for Opera/x.x or Opera x.x (ignoring remaining decimal places); pc works
		bName='MDVC';
		//userAgent:Mozilla/5.0 (Windows NT 5.1) AppleWebKit/534.57.2 (KHTML, like Gecko) Version/5.1.7 Safari/534.57.2
		var tmpSplitt=navigator.userAgent.split("/");
		var tmpstr=tmpSplitt[3];
		var tmpstr2=tmpstr.split(" ");
		bVersion=tmpstr2[0];
	}	else {
		if (/Maxthon[\/\s](\d+\.\d+)/.test(navigator.userAgent)){ //test for Opera/x.x or Opera x.x (ignoring remaining decimal places); pc works
			bName='Maxthon';
			//userAgent:Mozilla/5.0 (Windows NT 5.1) AppleWebKit/534.57.2 (KHTML, like Gecko) Version/5.1.7 Safari/534.57.2
			var tmpSplitt=navigator.userAgent.split("/");
			var tmpstr=tmpSplitt[3];
			var tmpstr2=tmpstr.split(")");
			bVersion=tmpstr2[0];
		}	else {
			if (/Firefox[\/\s](\d+\.\d+)/.test(navigator.userAgent)){ //test for Firefox/x.x or Firefox x.x (ignoring remaining digits); pc works
				bName='Firefox';
				bVersion=RegExp.$1; // capture x.x portion and store as a number
			} else {
				if (/MSIE (\d+\.\d+);/.test(navigator.userAgent)){ //test for MSIE x.x;
					bName='IE';
					bVersion=new Number(RegExp.$1); // capture x.x portion and store as a number
				} else {
					if (/Opera[\/\s](\d+\.\d+)/.test(navigator.userAgent)){ //test for Opera/x.x or Opera x.x (ignoring remaining decimal places); pc works
						bName='Opera';
						bVersion=RegExp.$1; // capture x.x portion and store as a number
					} else {
						if (/Edg[\/\s](\d+\.\d+)/.test(navigator.userAgent)){ //test for Edge/x.x (Chromium Edge uses Edg/ prefix)
							bName='Edge';
							bVersion=RegExp.$1; // capture x.x portion and store as a number
						} else {
							if (/Chrome[\/\s](\d+\.\d+)/.test(navigator.userAgent)){ //test for Opera/x.x or Opera x.x (ignoring remaining decimal places); pc works
								bName='Chrome';
								var tmpSplitt=navigator.userAgent.split("/");
								var tmpstr=tmpSplitt[3];
								var tmpstr2=tmpstr.split(" ");
								bVersion=tmpstr2[0];
							} else {
								if (/Safari[\/\s](\d+\.\d+)/.test(navigator.userAgent)){ //test for Opera/x.x or Opera x.x (ignoring remaining decimal places); pc works
									bName='Safari';
									//userAgent:Mozilla/5.0 (Windows NT 5.1) AppleWebKit/534.57.2 (KHTML, like Gecko) Version/5.1.7 Safari/534.57.2
									var tmpSplitt=navigator.userAgent.split("/");
									var tmpstr=tmpSplitt[3];
									var tmpstr2=tmpstr.split(" ");
									bVersion=tmpstr2[0];
								} else {
								}
							}
						}
					}
				}
			}
		}
	}
	return bName+','+bVersion;
}
function readmultifiles(files) {
// Brilliant multiple file opner, stolen of the internett.
// Input
//  Files, object returnd from the <input type=file. The files.
// Output
//  Fills the token arrays and constants of the server JS
//
// .txt - is all types in one file: HTML SCRIPT CSS and old token_status
// .html - HTML part is replaced, all the others is unchanged
// .css - as HTML for CSS styles
// .js - as HTML for javascript SCRIPT
    var reader = new FileReader();
    function readFile(index) {
    if(index>=files.length) {
        location.reload();                                                        // No more files, reload page.
        return;                                                                   // We "should" never gett to this instruction.
    }
    var file=files[index];
    reader.onload=function(e) {
        // get file content
        var bin=e.target.result;
        var filetype=files[index].name.match(/\.\w+$/);                           // Gets the .txt, .css and so on from the file name.
        var filetype=filetype[0];                                                 // convert array to string.
        var add=(filetype=='.token');
        Save_Token_Edit(bin,filetype,add);                                            // Server JS, oppdates serves tokens, localy.
        // do sth with bin
        readFile(index+1);                                                        // Recurson, wow.
    }
    reader.readAsText(file,'UTF-8');
    }
    readFile(0);
}    
function drop_handler(ev) {
    ev.preventDefault();
    // Get the id of the target and add the moved element to the target's DOM
    let dt = ev.dataTransfer
    let files = dt.files

    readmultifiles(files);                                                // Local JS function, loads files to token globals in server JS.
//    location.reload();                                                       // If the function above don't do this, do it here.
}
function findGetParameter(parameterName) {
    var result = null,
        tmp = [];
    location.search
        .substr(1)
        .split("&")
        .forEach(function (item) {
          tmp = item.split("=");
          if (tmp[0] === parameterName) result = decodeURIComponent(tmp[1]);
        });
    return result;
}
function buildLobbyUrl() {
    var target = '/lobby';
    var keys = ['server', 'mdvcversion', 'clienthash', 'navn'];
    var params = [];
    var seen = {};
    var i;
    for (i = 0; i < keys.length; i++) {
        var key = keys[i];
        var value = findGetParameter(key);
        if ((value == null) || (value === '')) continue;
        seen[key] = true;
        params.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
    }
    if (typeof localStorage !== 'undefined') {
        try {
            var raw = localStorage.getItem('coc_mdvc_launch_context');
            if (raw) {
                var parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') {
                    for (i = 0; i < keys.length; i++) {
                        var key2 = keys[i];
                        if (seen[key2]) continue;
                        var storedValue = String(parsed[key2] || '').trim();
                        if (!storedValue) continue;
                        params.push(encodeURIComponent(key2) + '=' + encodeURIComponent(storedValue));
                    }
                }
            }
        } catch (e) {}
    }
    return params.length ? (target + '?' + params.join('&')) : target;
}
function lsOK() {
    OK=true;
    try {
        localStorage.setItem('mdvc_ts_test','test');
    } catch (error) {
        OK=false;
    }
    if(localStorage.getItem('mdvc_ts_test')=='test') {
        localStorage.removeItem('mdvc_ts_test')
    } else OK=false;
    return OK;
}
function dawn() {
    try {
        CompressLog();
    } catch (error) {
        console.log('CopressLog Error:'+error);
    }
    
    var lsSize=JSON.stringify(localStorage).length/(1024*1024);
    var items=GetLogCount2('data');
    var items2=GetLogCount('terning');
    if(lsOK()==false) {
        console.log('Trim localStorage KRITISK: cnt:'+items+', cnt2:'+items2+', isOK:'+lsOK()+', Size:'+Math.round(lsSize*100)/100+'mb. ');
        if(confirm("Ikke noe mere plass i nettleseren, kan jeg slette litt av ternings loggen for å få plass?")) {
            TrimLog2('data');
            if(lsOK()==false) {
                if(confirm("Fremdeles ikke plass i nettleseren, kan jeg slette hele ternings loggen for å få plass?"))
                    ClearLog2();
            }
        }
        lsSize=JSON.stringify(localStorage).length/(1024*1024);
        items=localStorage.getItem('mdvc_ts_log2_count_data');
        items2=localStorage.getItem('mdvc_ts_log_count_terning');
        console.log('Trimed localStorage KRITISK: cnt:'+items+', cnt2:'+items2+', isOK:'+lsOK()+', Size:'+Math.round(lsSize*100)/100+'mb. ');
    }
    if((lsSize>4)||(items>400)||(items2>400)) {
        console.log('Trim localStorage: cnt:'+items+', cnt2:'+items2+', isOK:'+lsOK()+', Size:'+Math.round(lsSize*100)/100+'mb. ');
        if(confirm("Du har en så stor log av terninger osv at det vil gjøre siden tregere, vil du slette litt av den?")) {
            TrimLog2('data');
            TrimLog('terning');
            lsSize=JSON.stringify(localStorage).length/(1024*1024);
            items=localStorage.getItem('mdvc_ts_log2_count_data');
            items2=localStorage.getItem('mdvc_ts_log_count_terning');
            console.log('Trimed localStorage: cnt:'+items+', cnt2:'+items2+', isOK:'+lsOK()+', Size:'+Math.round(lsSize*100)/100+'mb. ');
        }
    }

    gbgColor=document.bgColor;
	gfgColor=document.fgColor;
	galColor=document.alinkColor;
	glcColor=document.linkColor;
	gvlColor=document.vlinkColor;
    if(document.getElementById('terning')) document.getElementById('terning').addEventListener("drop", drop_handler);

    mdvcversion=findGetParameter('mdvcversion');

  if(Les('navn')=='') {
    //alert(GetLogCount('navn'));
    if(GetLogCount('navn')>0) SettNavn(GetLog('navn',GetLogCount('navn')));
  }

	add_log('dawn: start');
	add_log('browser_ID():'+browser_ID());

	GettPrintFineLength();
	LastReset.setTime(0);
	LastWatchdog.setTime(0);
	add_log('dawn: TagBrowser()');
	TagBrowser();
	var LocTid = new Date(); 										/* Gett local clients (browsers) date and time */
	var ServTid = TidsString2DateTime(Les("loadloctid"));			/* Read hidden value from form containing time on the server, sett by the server */
	idice.tiddif = LocTid.getTime() - ServTid.getTime();			/* Calculates time difference between the server and the client, idice is an object containg all the roald dice and times */
	add_log('dawn: ResetthisFunc()');
	ResetthisFunc();
	document.forms[0].terning.focus();								/* Sett focus to the dice field. Makes it easyer for the Player */
	document.forms[0].terning.select();
	add_log('dawn: t=setTimeout(refreshHTML(),1000)');
	scheduleRefresh(refreshHTML, 1000);
	add_log('dawn: syschange()');
	syschange();
	if(Les('navn')!=GetLog('navn',GetLogCount('navn'))) {
	 if(Les('navn')!=''){
		 AddLog('navn',Les('navn'),Les('system'));
		 LogPosUser=-1;
	 }
	}
	LogPos=-1;
	add_log('dawn: init2()');
	init2();
	add_log('dawn: SettDice()');
	SettDice('');
	var blingImg = document.getElementById("loadimg");
	blingImg.style.height="0px";                      /* image height */
	blingImg.style.width="0px";                       /* image width */
    clearTimeout(tfocus_hjelp);
	tfocus_hjelp=setTimeout(function() { SetInnerHTML("hjelp","<B>Press CTRL-F1 for more information on the individual fields.</B>[<A HREF=help.html>more</a>]<BR>"); },2000);

	if(navigator.appVersion.indexOf("Android")>-1){
	 buttons('ON');
	}
	//     add_log2("navigator.appName:"+navigator.appName+"///navigator.appVersion:"+navigator.appVersion+"///window.opera:"+window.opera);
    clearTimeout(HyperWatchdogtimer);
    HyperWatchdogtimer = setTimeout(CheckAjax, 65000);
	// Check for loadsheet parameter from lobby
	var params = new URLSearchParams(window.location.search);
	var loadsheetUrl = params.get('loadsheet');
	var loadsheetProtect = params.get('protect');
	if (loadsheetUrl) {
		// Strip loadsheet params from URL to prevent infinite loop
		// (formular_oppdater calls dawn() + location.reload())
		params.delete('loadsheet');
		params.delete('protect');
		var cleanUrl = window.location.pathname + (params.toString() ? '?' + params.toString() : '');
		history.replaceState(null, '', cleanUrl);
		setTimeout(function() { formular_oppdater(loadsheetUrl, loadsheetProtect || ''); }, 100);
	}

	return false;
}
function blocksubmit() {
     SuperWatchdog();
     return false;
}
function syschange() {
/* Updates the targetnumber field, only showen when the selected system i WoD or WoDv2 */
/* Updates the logo of the RPG system on the web page, cosmetic */
/* INPUT: system variable from the Player HTML page, the RPG system */
/* OUTPUT: bling eliment of the Playre web page, setts the logo of the RPG system om the Player page */
    var image_height= [  30,       30,        30,         30,        30,      30,      30,       30,        32,       61,          28,         35];
    var image_width=  [  36,       30,        60,         60,        30,      87,     176,      176,       177,      160,         100,        100];
    SuperWatchdog()
    settarget();														/* Displays targetnumber input field in the browser if the RPG system is WoD or WoDv2 */
    FillTokenList(Les("system"));
	FillSuggestList(Les("system"));
    var blingImg = document.getElementById("bling");					/* Bling is where the logo of the RPG system slected is shown, its a GIF, can be aniamated */
    var sys=Les("system");                                              /* Get the selected system from browsers HTML form, system select menu */
    if (!systemLogos[sys]) sys=0;
    if (blingImg.getAttribute('src') !== systemLogos[sys]) blingImg.src=systemLogos[sys];
    blingImg.style.height=image_height[sys]+'px';						/* image height */
    blingImg.style.width=image_width[sys]+'px';						    /* image width */

    init_display_fortune_points();
}
function settarget() {
/* Setts target number and displays target number input field in the browser */
/* But only if the system value in the form is sett to WoD or WoDv2 */
/* INPUTS: Hidden form values system and targetdefaults, sett by server */
/* OUTPUTS: divtarget element in the form, either displaying target number field containing targetdefault input or not displaying targetnumber */
     system=Les("system");											/* Read the RPG system selected in the Player's webpages pulldown menu. */
     targetdefault=Les("targetdefault");							/* Hidden value in the Player's webpage, contains the default dice, sett by server. */
     if(system==5){                                                 /* B5 */
        if((targetdefault>100)||(targetdefault<0)) targetdefault=7;     /* Sanity checks default dice value */
     } else {
         if((targetdefault>100)||(targetdefault<1)) targetdefault=6;     /* Sanity checks default dice value */
     }

     if((system==6)||(system==7)) {					/* If the system is B5, WoD or WoDv2 then we must show the target number field in the HTML form */
        SetInnerHTML("divtarget","<INPUT TYPE=text value="+targetdefault+" name=target id=target maxlength=2 size=2 onKeyUp=ctrlhandleTarget(event)>");
     }else{
         if(system==5) {
            SetInnerHTML("divtarget","<INPUT TYPE=text value="+targetdefault+" name=target id=target maxlength=2 size=2 onkeyup=\"B5_target_change(event)\" ><i name=B5_target_txt id=B5_target_txt></i>");
         } else {
            SetInnerHTML("divtarget",'');		/* this is NOT B5, WoD or WoDv2, so we do not show the target number. */
         }
     }
}
function ShowHelp(typ) {
    tmp='';
    if(typ=='terning'){
        tmp="<B>To roll dice, enter the expression and press Enter, e.g.: 2t6+2.</B>[<A HREF=help.html#Terninger>more</a>]<BR>";
        tmp+="<B>You can use mathematical expressions such as multiplication, division, trigonometry etc.</B>[<A HREF=help.html#Matematikk>more</a>]<BR>"
        tmp+="<B>A dice roll can be commented with quotes, e.g.: \"Mechanics\" 4t6+1.</B>[<A HREF=help.html#Kommentarer_til_terning_slag>more</a>]<BR>"
        tmp+="<B>Emoji - WIN+. or CMD+CTRL+SPACE.<BR>"
        tmp+="<B><BR>Keyboard shortcuts:</B><BR>";
        tmp+="<B>CTRL+Arrow-Up - Previous command.</B><BR>";
        tmp+="<B>CTRL+Arrow-Down - Next command.</B><BR>";
        tmp+="<B>[INSERT] - Adds a token without rolling it.</B><BR>";
        tmp+="[<A HREF=help.html#Shell>more</a>]<BR>"
        tmp+="<B><BR>Commands:</B><BR>";
        tmp+="<B>who – Show logged-in users.</B> [<A HREF=help.html#who>more</a>]<BR>";
        tmp+="<B>write – write [username] message, sends message to one/several/all users.</B> [<A HREF=help.html#write>more</a>]<BR>";
        tmp+="<B>broadcast – broadcast [from-user] [to-user] lets several/all users see others' dice rolls.</B> [<A HREF=help.html#Broadcast>more</a>]<BR>";
        tmp+="<B>stat on – Shows statistics for last roll, there are many other stat commands.</B> [<A HREF=help.html#Statistikk>more</a>]<BR>";
        tmp+="<B>color – color [backgroundcolor] [textcolor] sets the client's color scheme.</B> [<A HREF=help.html#Color>more</a>]<BR>";
        tmp+="<B>buttons on – Shows a series of buttons/links for shortcut-key access via mouse.</B> [<A HREF=help.html#buttons>more</a>]<BR>";
        tmp+="<B>buttons off – hides the buttons.</B> [<A HREF=help.html#buttons>more</a>]<BR>";
        tmp+="<B>url – url [web address] shows a webpage in your window only.</B><BR>";
		tmp+="<B>log - log [number] sets the number of results shown.</B>[<A HREF=help.html#log_0>more</a>]<BR>";
		tmp+="<B>push - push [number] pushes previous rolls, default 0 (last).</B>[<A HREF=help.html#push>more</a>]<BR>";
		tmp+="<B>pull - pull [name] draws a random card from deck [name].</B>[<A HREF=help.html#pull>more</a>]<BR>";
		tmp+="<B>return - return [name] [card] returns [card] to deck [name].</B>[<A HREF=help.html#return>more</a>]<BR>";
		tmp+="<B>ls - ls [name] shows your cards in deck [name].</B>[<A HREF=help.html#ls>more</a>]<BR>";
		tmp+="<B><BR>File commands:</B><BR>";
		tmp+="<B>fls, fcd, fpwd, fmkdir, frm, frmdir, fup, fdown, fmv, fcat, fcp, fln – File management.</B> [<A HREF=help.html#fls>more</a>]<BR>";
		tmp+="<B>chmod, chown, chgrp, groups, groupadd, groupdel, groupmod – File permissions &amp; groups.</B> [<A HREF=help.html#chmod>more</a>]<BR>";
		tmp+="<B>export save – saves character sheet to server storage.</B> [<A HREF=help.html#export_save>more</a>]<BR>";
		tmp+="<B>import list – lists saved exports. import [file] – loads a saved export.</B> [<A HREF=help.html#import>more</a>]<BR>";
		tmp+="<B>quota – shows your disk usage and quota.</B> [<A HREF=help.html#quota>more</a>]<BR>";
		tmp+="<B><BR>Game commands:</B><BR>";
		tmp+="<B>game create/delete/enter/exit/invite/uninvite/accept/decline/list/info/broadcast – manage game sessions.</B> [<A HREF=help.html#game>more</a>]<BR>";
		tmp+="<B>lobby – return to the lobby.</B><BR>";
		tmp+="<B>logout – log out from the server.</B><BR>";
        SetInnerHTML("hjelp",tmp);
    } else if(typ=='navn'){
        tmp="<B>Your character's name, do not use special characters. The name must not be in use by another player.</B>";
        tmp+="<B><BR>Keyboard shortcuts:</B><BR>";
        tmp+="<B>CTRL+Arrow-Up - Previous name.</B><BR>";
        tmp+="<B>CTRL+Arrow-Down - Next name.</B><BR>";
        SetInnerHTML("hjelp",tmp);
    } else if(typ=='token'){
        tmp="<B>Tokens are pre-programmed instructions for the dice field.<BR>";
        tmp+="<B>A token is registered in the dice field with [token_name]:[token_value] (remove []), or [token_name1]+[token_name2]-[token_name3]:[token_value1]+[token_value2]-[token_value3].<BR>";
        tmp+="<B>A token is used by typing its name in the dice field.<BR>";
        tmp+="<B>A token is deleted by typing its name followed by colon (note: you must type the colon) in the dice field.<BR>";
        tmp+="<B><BR>Keyboard shortcuts:<BR>";
        tmp+="<B>+ Add token to the value in the dice field.<BR>";
        tmp+="<B>- Subtract token from the value in the dice field.<BR>";
        tmp+="<B>* Multiply the token with the value in the dice field.<BR>";
        tmp+="<B>/ Divide the value with the value in the dice field.<BR>";
        tmp+="<B>= Place the token in the dice field.<BR>";
        tmp+="<B>[DEL] Delete selected token.<BR>"
        tmp+="<B>[ENTER] Sends selected token for processing on the server.<BR>"
        tmp+="[<A HREF=helpSL.html#Tokens>more</a>]</B>";
        SetInnerHTML("hjelp",tmp);
    } else if(typ=='target'){
        SetInnerHTML("hjelp","<B>Difficulty level for a dice roll, varies by system <A HREF=helpSL.html#B5>B5</a> or <A HREF=help.html#WoD>WoD</a>.</B>");
    } else if(typ=='FP_type'){
        SetInnerHTML("hjelp","<B>By using saved fortune points you can influence the odds in B5. [<A HREF=help.html#Fortune_Points>more</a>]</B>");
    } else if(typ=='system'){
        SetInnerHTML("hjelp","<B>Select the RPG's rule system. [<A HREF=help.html#Spesial_regler_for_systemer>more</a>]</B>");
    } else if(typ=='passord'){
        SetInnerHTML("hjelp","<B>For a game master to communicate with the server, the correct password must be entered. The password is not processed until you leave the password field.</B>");
    } else {ClearHelp();}
}
function ClearHelp() {
    SetInnerHTML("hjelp",'');
}
