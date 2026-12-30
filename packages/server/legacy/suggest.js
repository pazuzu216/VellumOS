var oldins;
var posi = -1;
var suggestions=new Array();
/////////////////////////////////////////////////////////////////////////////////
function ClearTokenAss(lToken) {
	var tokenTest=GetToken(lToken);
	if(tokenTest!="") {
		return tokenTest;
	} else {
		return lToken;
	}
}
/////////////////////////////////////////////////////////////////////////////////
function FillSuggestList(sys) {
	var t;
	var lLogCount;
	var lsys;
	var tmpstr;
	lLogCount=GetLogCount('terning');
	suggestions.length=0;
	for(t=lLogCount;t>=0;t--) {
		lsys=ClearTokenAss(GetLogSys('terning',t));
		if(lsys==sys) {
			tmpstr=ClearTokenAss(GetLog('terning',t));
			if((tmpstr!='')&&(tmpstr!=undefined)) {
				if(suggestions.indexOf(tmpstr)==-1) {suggestions.push(tmpstr);} 
			}
		}
	}

	lLogCount=TokenArrayName.length;
	for(t=lLogCount;t>=0;t--) {
		tmpstr=TokenArrayName[t];
		if((tmpstr!='')&&(tmpstr!=undefined)) {
			if(suggestions.indexOf(tmpstr)==-1) {suggestions.push(tmpstr);} 
		}
	}

	suggestions.sort();    
}

    function setVisible(visi){
        var x = document.getElementById("shadow");
        var t = document.getElementsByName("terning")[0];
        x.style.position = 'absolute';
        x.style.top =  (findPosY(t)+3)+"px";
        x.style.left = (findPosX(t)+2)+"px";
        x.style.visibility = visi;
    }

    function init2(){
        outp = document.getElementById("output");
       // window.setInterval("lookAt()", 100);
        setVisible("hidden");
        document.onkeydown = keygetter; //needed for Opera...
        document.onkeyup = keyHandler;
    }

    function findPosX(obj)
    {
        var curleft = 0;
        if(obj)
            if (obj.offsetParent){
                while (obj.offsetParent){
                    curleft += obj.offsetLeft;
                    obj = obj.offsetParent;
                }
            }
            else if (obj.x)
                curleft += obj.x;
        return curleft;
    }

    function findPosY(obj)
    {
        var curtop = 0;
        if(obj)
            if (obj.offsetParent){
                curtop += obj.offsetHeight;
                while (obj.offsetParent){
                    curtop += obj.offsetTop;
                    obj = obj.offsetParent;
                }
            }
            else if (obj.y){
                curtop += obj.y;
                curtop += obj.height;
            }
        return curtop;
    }
    
    function lookAt(){
        try {
            var ins = document.getElementsByName("terning")[0].value;
        } catch (error) {
            var ins='';
            console.log('lookAt error:'+error);
        }
            if (oldins == ins) return;
            else if (posi > -1);
            else if (ins.length > 0){
                words = getWord(ins);
                if (words.length > 0){
                    clearOutput();
                    for (var i=0;i < words.length; ++i) addWord (words[i]);
                    setVisible("visible");
                    try {
                        input = document.getElementsByName("terning")[0].value;    
                    } catch (error) {
                        input='';
                    }
                    
                }
                else{
                    setVisible("hidden");
                    posi = -1;
                }
            }
            else{
                setVisible("hidden");
                posi = -1;
            }
            oldins = ins;                
    }
    
    function addWord(word){
        var sp = document.createElement("div");
        sp.appendChild(document.createTextNode(word));
        sp.onmouseover = mouseHandler;
        sp.onmouseout = mouseHandlerOut;
        sp.onclick = mouseClick;
        outp.appendChild(sp);
    }
    
    function clearOutput(){
        while (outp.hasChildNodes()){
            noten=outp.firstChild;
            outp.removeChild(noten);
        }
        posi = -1;
    }
    
    function getWord(beginning){
        var startsWith = new Array();
        var contains = new Array();
        var beginLower = beginning.toLowerCase();
        for (var i=0;i < suggestions.length; ++i){
            var s = suggestions[i].toLowerCase();
            if (s.indexOf(beginLower) === 0) {
                startsWith[startsWith.length] = suggestions[i];
            } else if (s.indexOf(beginLower) !== -1) {
                contains[contains.length] = suggestions[i];
            }
        }
        return startsWith.concat(contains);
    }
    
    function setColor (_posi, _color, _forg){
        outp.childNodes[_posi].style.background = _color;
        outp.childNodes[_posi].style.color = _forg;
    }
    
    function keygetter(event){
        if(event.which == 17) isCtrl=true;
        if(isCtrl==false){
            if (!event && window.event) event = window.event;
            if (event) key = event.keyCode;
            else key = event.which;
         }
           
    var element = document.querySelector(":focus");
	 var tmp_element_name;
	 if(element==null) { tmp_element_name=''; } else { tmp_element_name=element.name; }
    if((tmp_element_name=='terning')&&(isCtrl == true)) {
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
        } else  if((event.keyIdentifier=='F1')&&(isCtrl == true)){ ShowHelp('terning');}
    } else if((tmp_element_name=='navn')&&(isCtrl == true)) {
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
        } else  if((event.keyIdentifier=='F1')&&(isCtrl == true)){ ShowHelp('navn');}
    } else if((tmp_element_name=='target')&&(isCtrl == true)) {
        if((event.keyIdentifier=='F1')&&(isCtrl == true)){ ShowHelp('target');}
    } else if((tmp_element_name=='FP_type')&&(isCtrl == true)) {
        if((event.keyIdentifier=='F1')&&(isCtrl == true)){ ShowHelp('FP_type');}
    }  else if((tmp_element_name=='system')&&(isCtrl == true)) {
        if((event.keyIdentifier=='F1')&&(isCtrl == true)){ ShowHelp('system');}
    } else if((tmp_element_name=='passord')&&(isCtrl == true)) {
        if((event.keyIdentifier=='F1')&&(isCtrl == true)){ ShowHelp('passord');}
    }     
    
    }
        
    function keyHandler(event){
         if(event.which == 17) isCtrl=false;
 
        if (document.getElementById("shadow").style.visibility == "visible"){
        var textfield = document.getElementsByName("terning")[0];
        if (key == 40){ //Key down
            //alert (words);
            if (words.length > 0 && posi<words.length-1){
                if (posi >=0) setColor(posi, "#fff", "black");
                else input = textfield.value;
                setColor(++posi, "blue", "white");
                textfield.value = outp.childNodes[posi].firstChild.nodeValue;
            }
        }
        
        
        else if (key == 38){ //Key up
            if (words.length > 0 && posi >= 0){
                if (posi >=1){
                    setColor(posi, "#fff", "black");
                    setColor(--posi, "blue", "white");
                    textfield.value = outp.childNodes[posi].firstChild.nodeValue;
                }
                else{
                    setColor(posi, "#fff", "black");
                    textfield.value = input;
                    textfield.focus();
                    posi--;
                }
            }
        }
        else if (key == 27){ // Esc
            textfield.value = input;
            setVisible("hidden");
            posi = -1;
            oldins = input;
        }
        else if (key == 8){ // Backspace
            posi = -1;
            oldins=-1;
        }
        }
    }
    
    var mouseHandler=function(){
        for (var i=0; i < words.length; ++i)
            setColor (i, "white", "black");
    
        this.style.background = "blue";
        this.style.color= "white";
    }
    
    var mouseHandlerOut=function(){
        this.style.background = "white";
        this.style.color= "black";
    }
    
    var mouseClick=function(){
        document.getElementsByName("terning")[0].value = this.firstChild.nodeValue;
        setVisible("hidden");
        posi = -1;
        oldins = this.firstChild.nodeValue;
    }
