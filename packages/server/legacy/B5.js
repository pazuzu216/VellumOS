var b5_hitloc_x=167;
var b5_hitloc_y=140;
var b5_hitloc_aim_x=167;
var b5_hitloc_aim_y=140;
var b5_hitloc_col='black';
var b5_type=0;
var b5_lastmouseover;
var b5_lastmouseover2;
var b5_watchdog;
var b5_lastmouseovertime=new Date();
var b5_hitloc_on=false;
var b5_hitloc_scatter_on=false;


/////////////////////////////////////////////////////////////////////////////////
// Display only: P(sum >= target) for fair dice. Reflect the upper tail so
// each convolution only needs the smaller tail of the zero-based sum.
function diceSumTail(count, sides, target) {
    const maximum = count * sides;
    if (target <= count) return 1;
    if (target > maximum) return 0;
    const upper = maximum - target;
    const lower = target - count - 1;
    const limit = Math.min(upper, lower);
    // Bound work on the UI thread. The caller marks a normal estimate as approximate.
    if (limit > 50000 || count * (limit + 1) > 1000000) return null;
    let prev = new Float64Array(limit + 1);
    let next = new Float64Array(limit + 1);
    prev[0] = 1;
    for (let die = 0; die < count; die++) {
        let windowSum = 0;
        for (let i = 0; i <= limit; i++) {
            windowSum += prev[i];
            if (i >= sides) windowSum -= prev[i - sides];
            next[i] = windowSum / sides;
        }
        const swap = prev;
        prev = next;
        next = swap;
    }
    let probability = 0;
    for (const value of prev) probability += value;
    return upper <= lower ? probability : 1 - probability;
}

function lucky(typ, T, res) {
    const dice = (typ == 0 ? '1t' + T : String(T)).toLowerCase().replace(/d/g, 't');
    const parts = dice.split('t');
    const count = Number(parts[0]);
    const sides = Number(parts[1]);
    const result = Number(res);
    if (parts.length !== 2 || !Number.isInteger(count) || !Number.isInteger(sides) ||
        count <= 0 || sides <= 0 || !Number.isSafeInteger(count * sides) ||
        !Number.isFinite(result)) return 0;

    const system = Les("system");
    if (count === 1) {
        const lowWins = (system === 3 && (sides === 100 || sides === 20)) ||
            (system === 4 && sides === 20);
        return lowWins ? result / sides : 1 - (result - 1) / sides;
    }

    // GURPS: reflect the 3d6 sum. The legacy display uses a factor of 100 for low rolls.
    const reverse = system === 2 && count === 3 && sides === 6;
    const target = Math.ceil(reverse ? 21 - result : result);
    const tail = diceSumTail(count, sides, target);
    if (tail !== null) return reverse ? tail * 100 : tail;

    // A negative ratio tells the statistics view to show the uncertainty.
    const z = (target - 0.5 - expected_value_T(dice)) / standard_deviation(dice);
    return -Math.round(100 * StandardNormalQx(z)) / 100;
}

function lucky_b5(typ,T,res) {
    var ratio=0;
    
    if(typ==0) { T=1+'t'+T; }
    if(IsDice(T)){
        var lowtxt=T.toLowerCase();
        T=lowtxt.replace(/d/g,"t");
        var ResSplit1=T.split("t");
        if(ResSplit1.length=2){
           if((false==isNaN(ResSplit1[0]))&&(false==isNaN(ResSplit1[1]))) { 
                var DiceCnt=ResSplit1[0];
                var DiceTyp=ResSplit1[1];
                if((typ==1)&&(DiceCnt==2)&&(DiceTyp==6)&&(res>-6)&&(res<6)){
                      var B5_ratio  = new Array (100,97.22,91.67,83.33,72.22,58.33,41.67,27.78,16.67,8.33,2.78);
                      ratio=B5_ratio[res+5]/100;
                } else {
                    ratio=lucky(typ,T,res);
                } 
           }
        }
    }
    return ratio;
}
/////////////////////////////////////////////////////////////////////////////////
function isB5(t){
    var ret=false;
    var sys=idice.readsystem(t);
    var ResSplit1=new Array;
    var ResSplit2=new Array;
    
    if(sys==5){
        var tmpres=idice.readStatFlere(t);
        if(tmpres!=''){
            ResSplit1=tmpres.split(".");
            ResSplit2=ResSplit1[0].split(":");
            if((ResSplit2[0]=='2t6')||(ResSplit2[0]=='2T6')||(ResSplit2[0]=='2d6')||(ResSplit2[0]=='2D6')) { ret=true; }
        }
    }
    return ret;
}
/////////////////////////////////////////////////////////////////////////////////
////////////////////////////////////////////////////////////////////////////////
////////////////////////////////////////////////////////////////////////////////

function IsNumeric(sText){
   var ValidChars = "0123456789.,";
   var IsNumber=true;
   var Char;

   for (i = 0; i < sText.length && IsNumber == true; i++){ 
      Char = sText.charAt(i); 
      if (ValidChars.indexOf(Char) == -1) {
         IsNumber = false;
      }
   }
   return IsNumber;
}
/////////////////////////////////////////////////////////////////////////////////
////////////////////////////////////////////////////////////////////////////////
////////////////////////////////////////////////////////////////////////////////
function Fortune_Dice_Auto_Rol(){
	var FPtyp2=Les("FP_type")+1
	if(FPtyp2==1) {
		var bruker2=Les("navn");
		var t=idice.lengthraw();
		var tmpstr2;
		var tmpstr3;
		var orgres='';
		while(t>0) {
    		if((idice.readcommand(t)==0)&&(idice.readsystem(t)==5)){	// Dice and B5
    			tmpstr2=RemoveQouted(idice.readresultat(t));
    			tmpstr3=tmpstr2.split("=");	//2d6=( -5 +6) = -5 Vanlig:(5 +6) = 11
    			if(tmpstr3.length>3){
    				var tmpstr4=tmpstr3[0].toLowerCase();
    				tmpstr2=GetTokenEnd(MyTrim(tmpstr4));
    				if(tmpstr2==''){tmpstr2=MyTrim(tmpstr4);}   // Ikke noe token.
    				if((tmpstr2.indexOf('2d6',0)==0)||(tmpstr2.indexOf('2t6',0)==0)||IsNumeric(tmpstr2)){
    					tmpstr2=MyTrim(tmpstr3[2]);
    					tmpstr4=tmpstr2.split(" ");
    					orgres=tmpstr4[0];
    					break;
    				}
    			}
    		}
    		t--;
		}
		GetHTMLterningRP(5,bruker2,orgres+'+1d6',-8089);
	}
}
////////////////////////////////////////////////////////////////////////////////
////////////////////////////////////////////////////////////////////////////////
function UseFP(){
    var req23 = new XMLHttpRequest();
    //http://localhost:8081/terning.html?kom=FP&FPkom=use&FPtype=1&system=b5&navn=tst123&targetdefault=6
    //#,tst123,0,09/07/2012 21:45:32,199,FP_use,1,-2,22,20
    var FPtyp=Les("FP_type")+1 
    var bruker=Les("navn");
    req23.open("GET", ":8081/terning.html?kom=FP&FPkom=use&FPtype="+FPtyp+"&system=b5&navn="+bruker+"&tid="+new Date().getTime()+"&browsertag="+GetBrowserTab(),true);
    req23.onreadystatechange = function(){
            if (req23.readyState == 4&&req23.status == 200) {
                if(req23.responseText!="OK"){
                	alert("Timeout Error!");
                } else {
                	Fortune_Dice_Auto_Rol();
                }
            }
    }
    req23.send(null);	
}
////////////////////////////////////////////////////////////////////////////////
////////////////////////////////////////////////////////////////////////////////
function UseFP2(FPtyp){
	var req24 = new XMLHttpRequest();
	//http://localhost:8081/terning.html?kom=FP&FPkom=use&FPtype=1&system=b5&navn=tst123&targetdefault=6
//	#,tst123,0,09/07/2012 21:45:32,199,FP_use,1,-2,22,20
	var lFP=idice.FortunePoints;
	if((lFP>1)||((lFP==1)&&((FPtyp==3)||(FPtyp==5)))){	
		var bruker=Les("navn");
		req24.open("GET", ":8081/terning.html?kom=FP&FPkom=use&FPtype="+FPtyp+"&system=b5&navn="+bruker+"&tid="+new Date().getTime()+"&browsertag="+GetBrowserTab(),true);
		req24.onreadystatechange = function(){
			if (req24.readyState == 4&&req24.status == 200) {
				if(req24.responseText!="OK"){
					alert("Timeout Error!");
				} else {
					Fortune_Dice_Auto_Rol();
				}
			}
		}
		req24.send(null);	
	} else { alert('Du har ikke nok FortunePoints.'); }
}
////////////////////////////////////////////////////////////////////////////////
// INPUT: FP - FOrtunePoints left to the player, FPtyp-last type of fortune points used
//  target where on the Player's web page the menu will be printed.
// OUTPUT: Web code in the javascript for the Player to sett fortune point use.
// FPtyp - 
//   1 - Task Resolution: 2FP. Sl�r en fortune terning og legger til p� ferdighets resultaet. Dette kan gj�re omigjenn, men bare det h�yeste resultaet gjelder.
//   2 - Redde livet 2FP: Reduserer skaden til 13, slik at instant death er ung�tt.
//   3 - Pr�ve seg p� en handling uten � ha den ferdigheten som trengs: 1FP, og kun i desperate sitvajoner.
//   4 - Alleinn for � redde livet i en helt umulig sitvasjon, mins 2FP.
//   5 - Cultural tasks: 1FP. For � ginorere Xenorelations.
////////////////////////////////////////////////////////////////////////////////
function print_fortune_points(FP,FPtyp,target) {
	var tmpHTML;		
	
	var CostFP=2;					/* Cost for currently selected FP ouption/use */
	var AllinnFP=2;					/* Cost for Allinn, option 4. */
	if(FP>2) {AllinnFP=FP;}			/* Allinn cost all FP minimum 2. */
	
	if(FP==1){												/* If we have 1FP, only 3 and 5 are legal options.  */
		if(((FPtyp==1)||(FPtyp==2)||(FPtyp==4))&&(FPtyp!=5)) {FPtyp=3;}
	}
	
	switch(FPtyp){		/* Finds cost for corrently selected FP use. */
    	case 5:
    	case 3: CostFP=1;
    			break;
    	case 4: CostFP=AllinnFP;
    }
	
	tmpHTML='FP:'+FP;															/* FP is Fortune Points left to the Player. */
	tmpHTML+='<SELECT NAME=FP_type id=FP_type onchange=FP_type_change() onKeyUp=ctrlhandleFortunePoint(event)>';   		
	tmpHTML+='<option VALUE=1';
    if(FP<2) {tmpHTML+=' disabled'};											/* Player must have alleast 2FP left to use this option. */
    if(FPtyp==1) {tmpHTML+=' selected'};
    tmpHTML+='>Fortune dice -2</option><option VALUE=2';
    if(FP<2) {tmpHTML+=' disabled'};											/* Player must have alleast 2FP left to use this option. */
    if(FPtyp==2) {tmpHTML+=' selected'};
    tmpHTML+='>Dam=13 -2</option><option VALUE=3';
    if(FP<1) {tmpHTML+=' disabled'};											/* Player must have alleast 1FP left to use this option. */
    if(FPtyp==3) {tmpHTML+=' selected'};
    tmpHTML+='>Missing specialization -1</option><option VALUE=4';
    if(FP<AllinnFP) {tmpHTML+=' disabled'};										/* Player must have alleast 2FP left to use this option. */
    if(FPtyp==4) {tmpHTML+=' selected'};
    tmpHTML+='>Survive the impossible -'+AllinnFP+'</option><option value=5';
    if(FP<1) {tmpHTML+=' disabled'};											/* Player must have alleast 1FP left to use this option. */
    if(FPtyp==5) {tmpHTML+=' selected'};
    tmpHTML+='>Ignore Xenorelations -1</option>';
	tmpHTML+='</SELECT>';
	tmpHTML+='<button type="button" onclick="UseFP();"'
	if(FP<CostFP) {tmpHTML+=' disabled'};										/* Disables use FP button if player is to low on FPs. */
	tmpHTML+='>';
	if(FP<CostFP) tmpHTML+='X-('; else tmpHTML+='-'+CostFP;						/* Displayes cost of current option or dead smily if the user is out of FPs. */
	tmpHTML+='</button>';
	document.getElementById(target).innerHTML=tmpHTML;							/* Prints the FP menu on the Player's web page. */
}
////////////////////////////////////////////////////////////////////////////////
// INPUT: FP_type form the dropdown menu for type of FP use in the web page.
//  CurrentFP- Number of FortunePoints, FP_Type last selected type of FP use.
//OUTPUT: Web code in the javascript for the Player to sett fortune point use,
//  or will remove fortune point functionalty for the web page if system <> b5.
//  And setts the last type of FP request used to global JS var FP_Type.
////////////////////////////////////////////////////////////////////////////////
function FP_type_change() {
	FP_Type=Les("FP_type")+1;						/* Read the selected use of FP points for the Player's web page, +1 the select menu starts at 0 the RPG system at 1 */
	print_fortune_points(idice.FortunePoints,FP_Type,"fp");	/* Prints menu on the Player's web page with the CurrentFP listed and the FP_Type last type of FP use, fp is the div tag to print the menu in the web page */
}
////////////////////////////////////////////////////////////////////////////////
// INPUT: system and navn from the clients adressline/web request.
//   CurrentFP- Number of FortunePoints, FP_Type last selected type of FP use.
// OUTPUT: Web code in the javascript for the Player to sett fortune point use,
//   or will remove fortune point functionalty for the web page if system <> b5.
////////////////////////////////////////////////////////////////////////////////
function init_display_fortune_points() {
	var system=Les("system");											/* Read the RPG system selected in the Player's webpages pulldown menu. */
	var bruker=Les("navn");												/* Read user name selected on the Player's webpage. */
	if((system==5)&&(bruker!="")) {										/* System==5 is B5, only system that uses fortune points. bruker is the user, and if non is defined we can not use FP */
	    reqFP.open("GET", ":8081/terning.html?kom=FP&FPkom=get&system=b5&navn="+bruker+"&browsertag="+GetBrowserTab(),true);	/* Request the server du get the total number for fortune points avalible for user bruker */
	    reqFP.onreadystatechange = function() {
	            if (reqFP.readyState == 4&&reqFP.status == 200) {
	            	idice.FortunePoints=reqFP.responseText;						/* The request only returns the number for fortune points as ascii. No formating. */
	            	print_fortune_points(idice.FortunePoints,FP_Type,"fp");		/* Prints menu on the Player's web page with the CurrentFP listed and the FP_Type last type of FP use, fp is the div tag to print the menu in the web page */
	            }
	    }
	    reqFP.send(null);						
	} else {
		document.getElementById("fp").innerHTML='';						/* We can't print the PF menu for no so emty the web page of it. */
	}
}
////////////////////////////////////////////////////////////////////////////////
var draw = function(ctx) {
ctx.save();
ctx.beginPath();
ctx.moveTo(0,0);
ctx.lineTo(296.25,0);
ctx.lineTo(296.25,500);
ctx.lineTo(0,500);
ctx.closePath();
ctx.clip();
ctx.translate(0,0);
ctx.translate(0,0);
ctx.scale(1.25,1.25);
ctx.translate(0,0);
ctx.strokeStyle = 'rgba(0,0,0,0)';
ctx.lineCap = 'butt';
ctx.lineJoin = 'miter';
ctx.miterLimit = 4;
ctx.save();
ctx.fillStyle = "#000000";
ctx.beginPath();
ctx.moveTo(0,0);
ctx.lineTo(237,0);
ctx.lineTo(237,400);
ctx.lineTo(0,400);
ctx.lineTo(0,0);
ctx.closePath();
ctx.fill();
ctx.stroke();
ctx.restore();
ctx.save();
ctx.fillStyle = "#a8c3da";
ctx.beginPath();
ctx.moveTo(134.64,35.63);
ctx.bezierCurveTo(140.52,30.38,149.18,29.7,156.62,31.21);
ctx.bezierCurveTo(161.6,32.13,165.82,35.87,167.45,40.65);
ctx.bezierCurveTo(169.52,46.92,169.94,53.81,168.23,60.22);
ctx.bezierCurveTo(167.83,62.07,166.91,64.65,168.95,65.89);
ctx.bezierCurveTo(172.47,68,176.45,69.78,178.46,73.62);
ctx.bezierCurveTo(182.39,78.6,181.78,85.48,185.34,90.63);
ctx.bezierCurveTo(187.87,94.64,190.14,98.81,191.95,103.2);
ctx.bezierCurveTo(195.44,111.3,200.34,119.21,200.57,128.28);
ctx.bezierCurveTo(201.29,135.89,199.15,143.38,199.2,150.97);
ctx.bezierCurveTo(199.15,158.49,199.99,166.03,201.77,173.34);
ctx.bezierCurveTo(202.56,176.73,200.59,180.01,198.63,182.62);
ctx.bezierCurveTo(195.67,185.25,191.19,184.43,187.73,183.39);
ctx.bezierCurveTo(183.4,182.42,181.02,177.42,182.05,173.31);
ctx.bezierCurveTo(182.95,168.7,184.76,164.22,184.69,159.45);
ctx.bezierCurveTo(184.95,154.06,182.47,149.13,180.79,144.16);
ctx.bezierCurveTo(179.36,140.1,180.14,135.73,179.35,131.58);
ctx.bezierCurveTo(177.16,128.26,174.19,125.41,170.92,123.16);
ctx.bezierCurveTo(170.61,123.24,169.98,123.4,169.67,123.49);
ctx.bezierCurveTo(167.16,127.16,165.78,131.49,163.1,135.06);
ctx.bezierCurveTo(159.86,139.75,155.01,143.37,152.87,148.78);
ctx.bezierCurveTo(149.68,159.4,151.49,170.97,156.21,180.84);
ctx.bezierCurveTo(160.79,188.97,165.15,197.22,169.65,205.39);
ctx.bezierCurveTo(176.54,220.01,182.06,235.34,184.91,251.29);
ctx.bezierCurveTo(185.61,255.26,183.93,259.1,183.2,262.95);
ctx.bezierCurveTo(181.07,275.55,173.84,286.37,169.02,298.01);
ctx.bezierCurveTo(165.7,305.54,168.97,314.76,175.21,319.75);
ctx.bezierCurveTo(178.08,322.82,182.39,324.48,184.61,328.1);
ctx.bezierCurveTo(184.25,331.23,183.13,334.2,182.29,337.21);
ctx.bezierCurveTo(178.76,337.2,175.16,337.78,171.67,337.06);
ctx.bezierCurveTo(166.81,335.02,164.76,329.39,160.07,327.05);
ctx.bezierCurveTo(155.88,325.22,150.82,325.58,147.05,322.8);
ctx.bezierCurveTo(145.64,319.73,146.44,316.26,146.79,313.05);
ctx.bezierCurveTo(147.4,307.69,151.21,303.31,151.72,297.92);
ctx.bezierCurveTo(152.62,288.6,153.09,279.2,152.38,269.84);
ctx.bezierCurveTo(152.07,264.43,154.91,259.67,156.55,254.71);
ctx.bezierCurveTo(157.29,252.69,155.46,251.07,154.48,249.52);
ctx.bezierCurveTo(148.74,242.85,143.65,235.67,138.16,228.8);
ctx.bezierCurveTo(133.88,223.43,130.34,217.46,125.61,212.46);
ctx.bezierCurveTo(120.3,221.8,117.25,232.18,113.14,242.06);
ctx.bezierCurveTo(110.13,250.27,105.99,258.04,103.6,266.47);
ctx.bezierCurveTo(102.12,271.96,99.46,277.15,99.04,282.9);
ctx.bezierCurveTo(98.15,291.38,95.34,299.48,92.62,307.51);
ctx.bezierCurveTo(89.47,317.2,83.41,325.65,80.58,335.46);
ctx.bezierCurveTo(78.61,342.36,76.38,349.26,75.82,356.47);
ctx.bezierCurveTo(75.59,362.71,70.6,367.44,69.87,373.58);
ctx.bezierCurveTo(69.09,377.53,70.54,382.2,67.57,385.48);
ctx.bezierCurveTo(64.61,388.7,60.2,389.94,56.4,391.88);
ctx.bezierCurveTo(52.77,388.91,45.67,387.09,46.81,381.14);
ctx.bezierCurveTo(49.73,371.01,57.96,362.9,59.12,352.16);
ctx.bezierCurveTo(60.16,346.37,62.35,340.78,62.65,334.86);
ctx.bezierCurveTo(63.42,323.17,64.61,311.52,65.56,299.85);
ctx.bezierCurveTo(65.45,288.72,72.6,279.53,76.25,269.45);
ctx.bezierCurveTo(77.49,265.21,78.51,260.89,79.36,256.55);
ctx.bezierCurveTo(80.26,250.41,79.59,244.18,79.53,238.01);
ctx.bezierCurveTo(79.58,232.66,80.55,227.38,80.74,222.04);
ctx.bezierCurveTo(80.89,215.92,83.37,210.21,84.02,204.16);
ctx.bezierCurveTo(84.71,198.62,86.67,193.36,87.8,187.91);
ctx.bezierCurveTo(88.65,184.04,87.66,180.09,88.06,176.18);
ctx.bezierCurveTo(88.72,168.74,90.87,161.22,89.08,153.77);
ctx.bezierCurveTo(87.46,146.86,87.23,139.65,88.48,132.66);
ctx.bezierCurveTo(89.17,127.35,90.96,122,89.73,116.63);
ctx.bezierCurveTo(82.96,120.51,77,125.71,69.85,128.93);
ctx.bezierCurveTo(68.04,129.92,65.55,130.52,64.89,132.75);
ctx.bezierCurveTo(62.52,139.47,61.08,146.48,59.65,153.45);
ctx.bezierCurveTo(58.76,160.65,59.34,167.94,59.37,175.18);
ctx.bezierCurveTo(64.04,175.72,68.56,177.06,73.12,178.18);
ctx.bezierCurveTo(73.14,179.37,73.17,180.57,73.19,181.76);
ctx.bezierCurveTo(70.11,182.43,66.89,183.2,64.67,185.62);
ctx.bezierCurveTo(62.88,187.69,60.19,188.16,57.63,188.55);
ctx.bezierCurveTo(56.85,191.48,57.34,196.07,53.6,196.92);
ctx.bezierCurveTo(50.43,198.52,48.04,195.59,46.05,193.57);
ctx.bezierCurveTo(43.9,196.27,41.66,198.94,38.76,200.88);
ctx.bezierCurveTo(38.68,194.65,42.26,189.19,42.72,183.11);
ctx.bezierCurveTo(41.56,171.31,36.68,159.98,37.19,147.98);
ctx.bezierCurveTo(37.59,140.65,38.12,133.32,38.82,126.01);
ctx.bezierCurveTo(38.97,123.38,40.14,120.9,42,119.03);
ctx.bezierCurveTo(45.97,115.01,50.37,111.4,53.99,107.03);
ctx.bezierCurveTo(58.04,102.07,61.5,96.57,66.21,92.18);
ctx.bezierCurveTo(71.9,87.1,77.68,82.06,84.28,78.17);
ctx.bezierCurveTo(88.7,75.63,90.44,70.4,94.57,67.52);
ctx.bezierCurveTo(103.42,60.39,116.02,64.17,125.62,58.68);
ctx.bezierCurveTo(128.66,51.05,128.62,41.82,134.64,35.63);
ctx.closePath();
ctx.fill();
ctx.stroke();
ctx.restore();
ctx.save();
ctx.fillStyle = "#f3ffff";
ctx.beginPath();
ctx.moveTo(134.59,40.59);
ctx.bezierCurveTo(138.96,33.07,149.11,31.87,156.76,34.24);
ctx.bezierCurveTo(163.14,36.19,165.95,43.2,166.73,49.26);
ctx.bezierCurveTo(167.59,55.13,164.44,60.72,165.15,66.55);
ctx.bezierCurveTo(168.64,69.94,174.19,70.83,176.75,75.22);
ctx.bezierCurveTo(179.54,80.22,179.9,86.2,182.9,91.12);
ctx.bezierCurveTo(185.31,95.11,187.83,99.07,189.56,103.43);
ctx.bezierCurveTo(192.31,110.38,196.41,116.9,197.52,124.4);
ctx.bezierCurveTo(198.87,132.71,196.53,141.01,196.73,149.34);
ctx.bezierCurveTo(196.95,156.53,196.14,163.89,198.27,170.88);
ctx.bezierCurveTo(198.78,173.2,199.99,175.97,198.2,178.07);
ctx.bezierCurveTo(195.11,183.64,183.93,180.88,185.22,174.06);
ctx.bezierCurveTo(186.01,168.87,188.35,163.85,187.67,158.49);
ctx.bezierCurveTo(187.45,151.39,183.07,145.15,183.25,138.01);
ctx.bezierCurveTo(183.03,134.67,184.2,130.44,180.94,128.18);
ctx.bezierCurveTo(176.29,124.3,172.64,119.46,169.36,114.4);
ctx.bezierCurveTo(166.31,121.19,164.64,128.85,159.48,134.49);
ctx.bezierCurveTo(155.75,138.61,151.72,142.81,150.31,148.36);
ctx.bezierCurveTo(148.54,155.23,146.99,162.68,149.29,169.62);
ctx.bezierCurveTo(150.22,172.69,151.22,175.75,152.28,178.78);
ctx.bezierCurveTo(154.82,186.29,160.07,192.43,163.36,199.57);
ctx.bezierCurveTo(167.53,208.44,172.04,217.16,175.65,226.28);
ctx.bezierCurveTo(178.63,233.66,180.15,241.5,181.78,249.25);
ctx.bezierCurveTo(182.6,252.87,182.23,256.62,181.29,260.18);
ctx.bezierCurveTo(178.99,269.25,175.76,278.12,171.35,286.38);
ctx.bezierCurveTo(168.91,291.27,165.78,296.05,165.1,301.58);
ctx.bezierCurveTo(164.3,309.11,167.56,316.81,173.17,321.82);
ctx.bezierCurveTo(175.58,324.11,178.52,325.86,180.62,328.48);
ctx.bezierCurveTo(180.74,330.4,180.41,332.31,180.22,334.22);
ctx.bezierCurveTo(177.66,334.03,175.04,334.11,172.55,333.39);
ctx.bezierCurveTo(168.84,331.25,166.72,327.18,163.06,324.96);
ctx.bezierCurveTo(159.2,322.65,154.52,322.41,150.56,320.32);
ctx.bezierCurveTo(148.35,316.36,150.65,311.69,151.8,307.73);
ctx.bezierCurveTo(156.39,296.23,156.59,283.58,155.66,271.4);
ctx.bezierCurveTo(154.99,264.97,158.33,259.19,161.43,253.85);
ctx.bezierCurveTo(158.9,249.42,155.94,245.26,152.57,241.44);
ctx.bezierCurveTo(142.74,230.16,135.15,217.06,124.75,206.25);
ctx.bezierCurveTo(118.52,217.84,114.62,230.47,109.53,242.56);
ctx.bezierCurveTo(106.88,248.9,103.52,254.98,101.71,261.65);
ctx.bezierCurveTo(100.52,266.03,99.17,270.37,97.79,274.71);
ctx.bezierCurveTo(95.51,281.94,95.65,289.73,92.9,296.84);
ctx.bezierCurveTo(89.62,305.48,86.71,314.3,82.53,322.57);
ctx.bezierCurveTo(77.44,332.7,74.29,343.75,72.92,355);
ctx.bezierCurveTo(72.35,361.38,67.89,366.49,66.85,372.74);
ctx.bezierCurveTo(66.08,376.05,66.11,379.61,64.63,382.72);
ctx.bezierCurveTo(62.71,385.29,59.64,386.59,57,388.27);
ctx.bezierCurveTo(54.54,386.33,51.59,384.69,50.09,381.82);
ctx.bezierCurveTo(52.69,373.22,58.7,366.03,61.21,357.35);
ctx.bezierCurveTo(63.89,347.47,65.99,337.36,66.35,327.1);
ctx.bezierCurveTo(66.91,314.36,67.96,301.57,71.12,289.18);
ctx.bezierCurveTo(72.83,282.47,77.19,276.86,79.29,270.3);
ctx.bezierCurveTo(81.39,263.74,83.14,256.95,83.14,250.02);
ctx.bezierCurveTo(83.03,239.55,83.55,229.08,83.88,218.62);
ctx.bezierCurveTo(85.8,206.78,89.85,195.32,91.26,183.37);
ctx.bezierCurveTo(91.6,177.16,91.36,170.88,92.85,164.78);
ctx.bezierCurveTo(94.21,159.68,91.94,154.71,91.35,149.69);
ctx.bezierCurveTo(90.42,141.36,91.09,132.93,92.72,124.73);
ctx.bezierCurveTo(93.64,120.36,93.47,115.85,92.3,111.55);
ctx.bezierCurveTo(83.09,115.93,75.43,122.92,66.09,127.05);
ctx.bezierCurveTo(61.67,128.51,61.2,133.5,60.23,137.36);
ctx.bezierCurveTo(58.88,143.91,56.55,150.28,56.06,156.99);
ctx.bezierCurveTo(55.52,163.88,55.63,170.85,56.81,177.68);
ctx.bezierCurveTo(59.98,177.88,63.15,178.15,66.29,178.62);
ctx.bezierCurveTo(63.74,181.76,60.42,184.26,56.3,184.76);
ctx.bezierCurveTo(54.92,188.03,53.56,191.31,52.19,194.59);
ctx.bezierCurveTo(51.2,192.86,50.21,191.12,49.22,189.39);
ctx.bezierCurveTo(47.93,189.37,46.65,189.35,45.36,189.33);
ctx.bezierCurveTo(47,178.89,43.14,168.77,41.33,158.62);
ctx.bezierCurveTo(39.06,150.02,41.13,141.21,41.59,132.53);
ctx.bezierCurveTo(41.96,128.3,41.96,123.48,45.27,120.31);
ctx.bezierCurveTo(51.24,114.25,57.21,108.16,62.33,101.34);
ctx.bezierCurveTo(68.39,93.02,76.85,86.98,85.25,81.25);
ctx.bezierCurveTo(90.23,77.95,93.07,72.36,97.96,68.97);
ctx.bezierCurveTo(102.91,65.65,109.06,65.44,114.76,64.56);
ctx.bezierCurveTo(119.85,63.88,124.74,62.24,129.62,60.72);
ctx.bezierCurveTo(131.02,53.98,131.28,46.76,134.59,40.59);
ctx.closePath();
ctx.fill();
ctx.stroke();
ctx.restore();
ctx.restore();
};


function b5_draw_arraow(ArrowWidth,ArrowLength,Orbit,PointSize,sincos1,sincos2,dice){
   var drawingCanvas = document.getElementById('myDrawing');       // Check the element is in the DOM and the browser supports canvas

    if(drawingCanvas.getContext) {                     
       var context = drawingCanvas.getContext('2d');   //Canvas commands go here

        var sin30=sincos1;
        var cos30=sincos2;

        var x1=b5_hitloc_x-(ArrowWidth/2)*sin30+Orbit*cos30;
        var y1=b5_hitloc_y-(ArrowWidth/2)*cos30-Orbit*sin30;
        var x2=x1+ArrowLength*cos30;
        var y2=y1-ArrowLength*sin30;
        var xp1=x2+(ArrowWidth/2)*sin30-(PointSize/2)*sin30;
        var yp1=y2+(ArrowWidth/2)*cos30-(PointSize/2)*cos30;
        var xp2=b5_hitloc_x+(ArrowLength+Orbit+(PointSize/3))*cos30;
        var yp2=b5_hitloc_y-(ArrowLength+Orbit+(PointSize/3))*sin30;
        var xp3=x2+(ArrowWidth/2)*sin30+(PointSize/2)*sin30;
        var yp3=y2+(ArrowWidth/2)*cos30+(PointSize/2)*cos30;
        var x3=x2+ArrowWidth*sin30;
        var y3=y2+ArrowWidth*cos30;
        var x4=x1+ArrowWidth*sin30;
        var y4=y1+ArrowWidth*cos30;
        var xl=xp2+15*cos30-5;
        var yl=yp2-15*sin30+5;

        var retArr=b5_hitlochex(xp2,yp2,22.75,3,30,22,275,500);
        if(retArr[0]>0){
    
           context.strokeStyle = 'red';
           context.lineWidth=2;
           context.beginPath();
           context.arc(retArr[1],retArr[2],1,0,2*Math.PI);
           context.closePath();
           context.stroke();
           var hitloc_col = new Array ('black','red','blue','yellow','lime','silver','white','green');
           drawHex(retArr[1],retArr[2],22.75,hitloc_col[retArr[0]],3,0);
           if(dice>0){
                context.fillStyle = 'white';
                context.font="bold 15px Arial";
                context.fillText(dice,xl+1,yl+1);
                context.fillStyle = 'red';
                context.fillText(dice,xl,yl);
           }
        }

        var grd=context.createRadialGradient(b5_hitloc_x,b5_hitloc_y,5,b5_hitloc_x+60*sincos1,b5_hitloc_y+60*sincos2,125);
 
        grd.addColorStop(0,"white");
        grd.addColorStop(1,"red");

        var sin30=sincos1;
        var cos30=sincos2;

        context.fillStyle = grd;
        context.beginPath();
        context.moveTo(x1,y1);
        context.lineTo(x2,y2);
        context.lineTo(xp1,yp1);
        context.lineTo(xp2,yp2);
        context.lineTo(xp3,yp3);
        context.lineTo(x3, y3);
        context.lineTo(x4, y4);
        context.closePath();
        context.fill();
    }
    
}

function b5_show_scatter(){
    b5_draw_arraow(12,16,12,22,Math.sin(Math.PI/6),Math.cos(Math.PI/6),0); // 30
    b5_draw_arraow(12,16,12,22,Math.sin(3*Math.PI/6),Math.cos(3*Math.PI/6),0); // 0
    b5_draw_arraow(12,16,12,22,Math.sin(5*Math.PI/6),Math.cos(5*Math.PI/6),0); // -30
    b5_draw_arraow(12,16,12,22,-Math.sin(5*Math.PI/6),Math.cos(5*Math.PI/6),0); // -60
    b5_draw_arraow(12,16,12,22,-Math.sin(5*Math.PI/6),Math.cos(Math.PI/6),0); // +60
    b5_draw_arraow(12,16,12,22,Math.sin(-3*Math.PI/6),Math.cos(-3*Math.PI/6),0); // +90
    
    b5_draw_arraow(12,16,50,22,Math.sin(Math.PI/6),Math.cos(Math.PI/6),2); // 30
    b5_draw_arraow(12,16,50,22,Math.sin(3*Math.PI/6),Math.cos(3*Math.PI/6),1); // 0
    b5_draw_arraow(12,16,50,22,Math.sin(5*Math.PI/6),Math.cos(5*Math.PI/6),6); // -30
    b5_draw_arraow(12,16,50,22,-Math.sin(5*Math.PI/6),Math.cos(5*Math.PI/6),5); // -60
    b5_draw_arraow(12,16,50,22,-Math.sin(5*Math.PI/6),Math.cos(Math.PI/6),3); // +60
    b5_draw_arraow(12,16,50,22,Math.sin(-3*Math.PI/6),Math.cos(-3*Math.PI/6),4); // +90
    
    if((b5_hitloc_x<(275/2))&&(b5_hitloc_y<(500/2))){   // Vestre ovre hoyrne.
        var xc1=b5_hitloc_x+5;
        var yc1=b5_hitloc_y+5;
        var xc2=xc1+20;
        var yc2=yc1+60;
        var xc3=xc2+10;
        var yc3=yc2;
        var xc4=xc3;
        var yc4=yc3+10;

        var xn1=b5_hitloc_x+40;
        var yn1=b5_hitloc_y-10;
        var xn2=xn1+20;
        var yn2=yn1+20;
        var xn3=xn2+10;
        var yn3=yn2;
        var xn4=xn3;
        var yn4=yn3+5;

        var xm1=b5_hitloc_x+5;
        var ym1=b5_hitloc_y+90;
        var xm2=xm1+5;
        var ym2=ym1+20;
        var xm3=xm2+10;
        var ym3=ym2;
        var xm4=xm3;
        var ym4=ym3+10;
    } else if((b5_hitloc_x>(275/2))&&(b5_hitloc_y<(500/2))){   // Hoyre ovre hoyrne.
        var xc1=b5_hitloc_x-5;
        var yc1=b5_hitloc_y+5;
        var xc2=xc1-20;
        var yc2=yc1+60;
        var xc3=xc2-20;
        var yc3=yc2;        
        var xc4=xc3-100;
        var yc4=yc3+10;

        var xn1=b5_hitloc_x-40;
        var yn1=b5_hitloc_y-10;
        var xn2=xn1-20;
        var yn2=yn1+20;
        var xn3=xn2-10;
        var yn3=yn2;
        var xn4=xn3-77;
        var yn4=yn3+5;

        var xm1=b5_hitloc_x-5;
        var ym1=b5_hitloc_y+90;
        var xm2=xm1-5;
        var ym2=ym1+20;
        var xm3=xm2-10;
        var ym3=ym2;
        var xm4=xm3-140;
        var ym4=ym3+10;
    } else if((b5_hitloc_x>(275/2))&&(b5_hitloc_y>(500/2))){   // Hoyre nedre hoyrne.    
        var xc1=b5_hitloc_x-5;
        var yc1=b5_hitloc_y-5;
        var xc2=xc1-20;
        var yc2=yc1-60;
        var xc3=xc2-20;
        var yc3=yc2;        
        var xc4=xc3-100;
        var yc4=yc3-19;

        var xn1=b5_hitloc_x-40;
        var yn1=b5_hitloc_y+10;
        var xn2=xn1-20;
        var yn2=yn1-20;
        var xn3=xn2-10;
        var yn3=yn2;
        var xn4=xn3-77;
        var yn4=yn3+5;

        var xm1=b5_hitloc_x-5;
        var ym1=b5_hitloc_y-90;
        var xm2=xm1-5;
        var ym2=ym1-20;
        var xm3=xm2-10;
        var ym3=ym2;
        var xm4=xm3-140;
        var ym4=ym3;
    } else {   // vestre nedre hoyrne.
        var xc1=b5_hitloc_x+5;
        var yc1=b5_hitloc_y-5;
        var xc2=xc1+20;
        var yc2=yc1-60;
        var xc3=xc2+20;
        var yc3=yc2;        
        var xc4=xc3-20;
        var yc4=yc3-19;        

        var xn1=b5_hitloc_x+40;
        var yn1=b5_hitloc_y+10;
        var xn2=xn1+20;
        var yn2=yn1-20;
        var xn3=xn2+10;
        var yn3=yn2;
        var xn4=xn3;
        var yn4=yn3+5;

        var xm1=b5_hitloc_x+5;
        var ym1=b5_hitloc_y-90;
        var xm2=xm1+5;
        var ym2=ym1-20;
        var xm3=xm2+10;
        var ym3=ym2;
        var xm4=xm3;
        var ym4=ym3;
    }
    
    var drawingCanvas = document.getElementById('myDrawing');       // Check the element is in the DOM and the browser supports canvas

    if(drawingCanvas.getContext) {                     
       var context = drawingCanvas.getContext('2d');   //Canvas commands go here
       context.strokeStyle = 'white';
       context.lineWidth=5;
       context.beginPath();
       context.moveTo(xc1,yc1);
       context.lineTo(xc2,yc2);
       context.lineTo(xc3,yc3);
       context.stroke();
       context.strokeStyle = 'green';
       context.lineWidth=3;
       context.beginPath();
       context.moveTo(xc1,yc1);
       context.lineTo(xc2,yc2);
       context.lineTo(xc3,yc3);
       context.stroke();
       context.fillStyle = 'white';
       context.font="bold 15px Arial";
       context.fillText("Significant 4-5",xc4+1,yc4+1);
       context.fillText("Critical 6+,dam+2",xc4+1,yc4+15+1);
       context.fillStyle = 'red';
       context.fillText("Significant 4-5",xc4,yc4);
       context.fillText("Critical 6+,dam+2",xc4,yc4+15);
       
       context.strokeStyle = 'white';
       context.lineWidth=5;
       context.beginPath();
       context.moveTo(xn1,yn1);
       context.lineTo(xn2,yn2);
       context.lineTo(xn3,yn3);
       context.stroke();
       context.strokeStyle = 'green';
       context.lineWidth=3;
       context.beginPath();
       context.moveTo(xn1,yn1);
       context.lineTo(xn2,yn2);
       context.lineTo(xn3,yn3);
       context.stroke();
       context.fillStyle = 'white';
       context.font="bold 15px Arial";
       context.fillText("Normal 3-4",xn4+1,yn4+1);
       context.fillStyle = 'red';
       context.fillText("Normal 3-4",xn4,yn4);
       
       context.strokeStyle = 'white';
       context.lineWidth=5;
       context.beginPath();
       context.moveTo(xm1,ym1);
       context.lineTo(xm2,ym2);
       context.lineTo(xm3,ym3);
       context.stroke();
       context.strokeStyle = 'green';
       context.lineWidth=3;
       context.beginPath();
       context.moveTo(xm1,ym1);
       context.lineTo(xm2,ym2);
       context.lineTo(xm3,ym3);
       context.stroke();
       context.fillStyle = 'white';
       context.font="bold 15px Arial";
       context.fillText("Marginal 0-1, Dam-2",xm4+1,ym4+1);
       context.fillStyle = 'red';
       context.fillText("Marginal 0-1, Dam-2",xm4,ym4);
    }
}


function b5_settpoint(x,y,xa,ya,typ){
    b5_hitloc_x=x;
    b5_hitloc_y=y;
    b5_hitloc_aim_x=x;
    b5_hitloc_aim_y=y;
    b5_DrawHitLoc(typ);
}

function b5_DrawHitLoc(typ){
   b5_type=typ;
   document.getElementById("graph").innerHTML='<canvas id="myDrawing" width="296" height="525" onmouseleave="b5_hitlocover(event);" onmousemove="b5_hitlocover(event);" onmousedown="b5_hitlocdown(event);"></canvas>';

   var drawingCanvas = document.getElementById('myDrawing');       // Check the element is in the DOM and the browser supports canvas

    if(drawingCanvas.getContext) {                     
       var context = drawingCanvas.getContext('2d');   //Canvas commands go here
        context.strokeStyle = "#000000";
        context.fillStyle = "#FFFF00";
        context.beginPath();
        context.arc(100,100,50,0,Math.PI*2,true);
        context.closePath();
        context.stroke();
        context.fill();
        draw(context);
     }
    b5_hitloc_on=true;
    if(b5_hitloc_scatter_on==true) {b5_show_scatter();}
     b5_watchdog=setTimeout("b5_watchdogtimer()",500);                            /* Call refreshHTML every second. t is an global variable for handeling refreshHTML() timed event */
    
}

function b5_DrawHitLocOff(){
   b5_hitloc_on=false;
   document.getElementById("graph").innerHTML='';
}

function b5_watchdogtimer(){
    if(b5_hitloc_on==true){
        var nowtime=new Date;
        var t1=nowtime.getTime();
        if((undefined==b5_lastmouseovertime)) {
            b5_lastmouseovertime=new Date;
        }
        var t2=b5_lastmouseovertime.getTime();
        if((t1-t2)>750){
            b5_lastmouseovertime=new Date;
              var retArr=b5_hitlochex(1000,1000,22.75,3,30,22,275,500);
              if (retArr.length>3) {
                var tmpLast=retArr[0]+','+retArr[3]+','+retArr[4];
              } else {
                var tmpLast=retArr[0];
              }
              if((tmpLast)!=b5_lastmouseover){      
                  b5_lastmouseover=tmpLast;
                  b5_refreshgrid(retArr);
               }
        }
        b5_watchdog=setTimeout("b5_watchdogtimer()",500);                            /* Call refreshHTML every second. t is an global variable for handeling refreshHTML() timed event */
   }
}

function b5_hitlocaimpoint(x,y,col,r){
  var drawingCanvas = document.getElementById('myDrawing');  

   if(drawingCanvas.getContext) {
       var context = drawingCanvas.getContext('2d'); 
       context.fillStyle='red';
       context.font="15px Arial";
       context.fillText(b5_defaultdistance(r),x+3,y-8);

       context.strokeStyle = col;
       context.lineWidth=2;
       context.beginPath();
       context.arc(x,y,5,0,2*Math.PI);
       context.closePath();
       context.stroke();

       context.beginPath();
       context.arc(x,y,1,0,2*Math.PI);
       context.closePath();
       context.stroke();

       context.lineWidth=1;
       context.beginPath();
       context.moveTo(x-15,y);
       context.lineTo(x-8,y);
       
       context.moveTo(x+8,y);
       context.lineTo(x+15,y);
       
       context.moveTo(x,y+8);
       context.lineTo(x,y+15);
       
       context.moveTo(x,y-8);
       context.lineTo(x,y-15);
       context.closePath();
       context.stroke();
    } 
}

function b5_defaultdistance(r){
    var pixeldist=Math.sqrt(Math.pow(b5_hitloc_x-b5_hitloc_aim_x,2)+Math.pow(b5_hitloc_y-b5_hitloc_aim_y,2));
    var hexdia=r+r*Math.cos(Math.PI/6);
    return Math.round(1.2*pixeldist/hexdia);
}

function b5_hitlocdown(event){
  var x = event.pageX; 
  var y = event.pageY; 

  var canvas = document.getElementById("myDrawing");

  x -= canvas.offsetLeft;
  y -= canvas.offsetTop;

  var retArr=b5_hitlochex(x,y,22.75,3,30,22,275,500);
  if(retArr[0]>-1){
      b5_lastmouseover='';
      if(retArr[0]==8){      
          var retArr2=b5_hitlochex(b5_hitloc_x,b5_hitloc_y,22.75,3,30,22,275,500);
          if (retArr2.length>3) {
            var tmpLast=retArr2[0]+','+retArr2[3]+','+retArr2[4]+','+Math.round(b5_hitloc_x)+','+Math.round(b5_hitloc_y)+','+Math.round(b5_hitloc_aim_x)+','+Math.round(b5_hitloc_aim_y);
          } else {
            var tmpLast=retArr2[0];
          }
          if(b5_type==0) {
            SettRull('write SL \"B5_HitLocAimPointReset:'+tmpLast+'\"');        // Spiller
          } else {
            SettDice('write \"\" \"B5_HitLocAimPointReset:'+tmpLast+'\"');        // SSL  
          }
      } else if(retArr[0]==9){
           b5_DrawHitLocOff();
      } else if(retArr[0]==10){
          if(b5_hitloc_scatter_on==true) {b5_hitloc_scatter_on=false;}else{b5_hitloc_scatter_on=true;}
      } else if(retArr[0]==11){
            b5_hitloc_x=167;
            b5_hitloc_y=140;
            b5_hitloc_aim_x=167;
            b5_hitloc_aim_y=140;            
            b5_hitloc_scatter_on=false;
      } else if(retArr[0]==12){
            b5_hitloc_aim_x=b5_hitloc_x;
            b5_hitloc_aim_y=b5_hitloc_y;
      }
      else {  
          b5_hitloc_x=retArr[1];
          b5_hitloc_y=retArr[2];
          if(retArr[0]==1) { b5_hitloc_col='red';} else {b5_hitloc_col='black';}
     }
  }    
}

/*
 SL>SL"5-Foot-Left
bob5b>SL:B5_HitLocAimPointReset:6,5,9,201,396
SL>SL"4-Foot-Right
bob5b>SL:B5_HitLocAimPointReset:6,1,11,64,475
SL>SL"3-Hand-Left
bob5b>SL:B5_HitLocAimPointReset:6,6,5,235,219
SL>SL"2-Hand-Right
bob5b>SL:B5_HitLocAimPointReset:6,1,5,64,239
SL>SL"1-Leg-Left
bob5b>SL:B5_HitLocAimPointReset:5,5,8,201,357
SL>SL"0-Leg-Right
bob5b>SL:B5_HitLocAimPointReset:5,2,10,98,416
bob5b>SL:B5_HitLocAimPointReset:5,2,9,98,377
SL>SL:9-Thigh-Left
bob5b>SL:B5_HitLocAimPointReset:3,5,7,201,318
bob5b>SL:B5_HitLocAimPointReset:3,5,6,201,278
bob5b>SL:B5_HitLocAimPointReset:3,5,5,201,239
SL>SL:8-Thigh-Right
bob5b>SL:B5_HitLocAimPointReset:3,2,8,98,337
bob5b>SL:B5_HitLocAimPointReset:3,3,7,132,318
bob5b>SL:B5_HitLocAimPointReset:3,3,6,132,278
bob5b>SL:B5_HitLocAimPointReset:3,3,5,132,239
SL>SL:7-Arm-Venstre
bob5b>SL:B5_HitLocAimPointReset:5,6,4,235,180
bob5b>SL:B5_HitLocAimPointReset:5,6,3,235,140
SL>SL:6-Arm-Høyre
bob5b>SL:B5_HitLocAimPointReset:5,1,4,64,199
bob5b>SL:B5_HitLocAimPointReset:5,1,3,64,160
bob5b>SL:B5_HitLocAimPointReset:5,2,3,98,140
SL>SL:5-Groin
bob5b>SL:B5_HitLocAimPointReset:4,4,6,166,258
SL>SL:4-Vitals
bob5b>SL:B5_HitLocAimPointReset:4,4,5,166,219
bob5b>SL:B5_HitLocAimPointReset:4,4,4,166,180
bob5b>SL:B5_HitLocAimPointReset:4,3,4,132,199
SL>SL"-Torso-Venstre
bob5b>SL:B5_HitLocAimPointReset:3,5,3,201,160
bob5b>SL:B5_HitLocAimPointReset:3,5,2,201,121
SL>SL"-Torso-Høyre
bob5b>SL:B5_HitLocAimPointReset:3,3,3,132,160
bob5b>SL:B5_HitLocAimPointReset:7,4,3,166,140
bob5b>SL:B5_HitLocAimPointReset:3,3,2,132,121
bob5b>SL:B5_HitLocAimPointReset:3,4,2,166,101
bob5b>SL:B5_HitLocAimPointReset:3,3,1,132,81
SL>SL"-Hode
bob5b>SL:B5_HitLocAimPointReset",5,1,201,81
bob5b>SL:B5_HitLocAimPointReset",4,1,166,61
 */

function b5_refreshgrid(retArr){
  var drawingCanvas = document.getElementById('myDrawing');       // Check the element is in the DOM and the browser supports canvas
  if(drawingCanvas.getContext) {                     
    var context = drawingCanvas.getContext('2d');   //Canvas commands go here   
    draw(context);
    context.fillStyle = 'black';
    context.fillRect(0,500,297,525);
    b5_hitlocaimpoint(b5_hitloc_x,b5_hitloc_y,b5_hitloc_col,22.75);
    if(retArr[0]==8){context.fillStyle = 'green';}else {context.fillStyle = 'gray';}
    context.fillRect(5,500,58,21);
    context.fillStyle = 'black';
    context.font="20px Arial";
    context.fillText("SEND",7,518);
    if(retArr[0]==10){context.fillStyle = 'green';}else {context.fillStyle = 'gray';}
    context.fillRect(65,500,95,21);
    context.fillStyle = 'black';
    context.font="20px Arial";
    context.fillText("SCATTER ",66,518);
    if(retArr[0]==11){context.fillStyle = 'green';}else {context.fillStyle = 'gray';}
    context.fillRect(162,500,68,21);
    context.fillStyle = 'black';
    context.font="20px Arial";
    context.fillText("RESET",163,518);
    if(b5_type==1){
        if(retArr[0]==12){context.fillStyle = 'green';}else {context.fillStyle = 'gray';}
        context.fillRect(232,500,39,21);
        context.fillStyle = 'black';
        context.font="20px Arial";
        context.fillText("AIM",234,518);
    }
    if(retArr[0]==9){context.fillStyle = 'red';}else {context.fillStyle = 'gray';}
    context.fillRect(270,7,21,26);
    context.fillStyle = 'black';
    context.font="20px Arial";
    context.fillText("X",274,27);

  }
                       //             0      1       2       3       4      5        6       7
  if(retArr[0]>0){//               hidden  mis   head   torso    vitals  arm      hand   deault
      var hitloc_col = new Array ('black','red','blue','yellow','lime','silver','white','green');
      drawHex(retArr[1],retArr[2],22.75,hitloc_col[retArr[0]],3,0);
      if(drawingCanvas.getContext) {                     
        var context = drawingCanvas.getContext('2d');   //Canvas commands go here
        context.font="30px Arial";
        context.fillStyle = hitloc_col[retArr[0]];
        switch(retArr[0]){
            case 2: context.fillText("Head (1)",10,30);
                    break;
            case 3: if(retArr[4]>=5){
                        if(retArr[3]>=5){context.fillText("L. Thigh (9)",10,30);} else {context.fillText("R. Thigh (8)",10,30);}           
                    } else {
                        if(retArr[3]>=5){context.fillText("Torso (3)",10,30);} else {context.fillText("Torso (2)",10,30);}
                    }
                    break;
            case 4: if(retArr[4]>=6){context.fillText("Groin (5)",10,30);} else {context.fillText("Vitals (4)",10,30);}
                    break;
            case 5: if(retArr[4]>=5){ 
                        if(retArr[3]>=5){context.fillText("L. Leg (11)",10,30);} else {context.fillText("R. Leg (10)",10,30);}
                    } else {
                        if(retArr[3]>=5){context.fillText("L. Arm (7)",10,30);} else {context.fillText("R. Arm (6)",10,30);}
                    }
                    break;
            case 6: if(retArr[4]>=7){ 
                        if(retArr[3]>=5){context.fillText("L. Foot (15)",10,30);} else {context.fillText("R. Foot (14)",10,30);}
                    } else {
                        if(retArr[3]>=5){context.fillText("L. Hand (13)",10,30);} else {context.fillText("R. Hand (12)",10,30);}
                    }
                    break;
             
        }
        if(retArr[5]==1){
            context.fillText("Default",10,55);
            context.fillText("Aim Point",10,79);            
        } 
        
      }
      
  }    
  if(b5_hitloc_scatter_on==true) {b5_show_scatter();}
  
}


function b5_hitlocover(event){
  b5_lastmouseovertime=new Date;
  var x = event.pageX; 
  var y = event.pageY; 

  var canvas = document.getElementById("myDrawing");

  x -= canvas.offsetLeft;
  y -= canvas.offsetTop;
  
/*  var b5_lastmouseover;
  var b5_watchdog;
  var b5_lastmouseovetimer=new Date();
*/
  
  var retArr=b5_hitlochex(x,y,22.75,3,30,22,275,500);
  if (retArr.length>3) {
    var tmpLast=retArr[0]+','+retArr[3]+','+retArr[4];
  } else {
    var tmpLast=retArr[0];
  }
  if((tmpLast)!=b5_lastmouseover){      
      b5_lastmouseover=tmpLast;
      b5_refreshgrid(retArr);
   }
}

function b5_hitlochex(xm,ym,r,wid,xl1,yl1,xl2,yl2){  
    
                      //      1 2 3 4 5 6 7 8
    var show_hex = new Array (0,0,0,1,1,1,0,0,
                              0,1,1,3,2,2,1,1,
                              1,1,1,3,3,3,1,1,
                              1,5,5,3,3,3,5,1,
                              1,5,1,4,4,1,5,1,
                              1,6,1,3,4,3,6,1,
                              1,1,1,3,4,3,1,1,
                              1,1,1,3,1,3,1,1,
                              1,1,3,1,1,5,1,1,
                              1,1,5,1,1,6,1,1,
                              1,1,5,1,1,1,1,1,
                              1,6,1,1,1,1,1,0,
                              0,6,0,1,0,0,0,0);

    var retArr=new Array;
    var found=false;
    var x;
    var y;
    
    var Xidx=0;
    var Yidx=0;
    
    var sin30=Math.sin(Math.PI/6);
    var cos30=Math.cos(Math.PI/6);

    var rsin30=r*sin30;
    var rcos30=r*cos30;
       
    var x6;
    var y6;
    var x1;
    var y1;      
    var x2;
    var y2;
    var x3;
    var y3;
    var x4;
    var y4;
    var x5;
    var y5;

    if((xm>5)&&(xm<58)&&(ym>500)&&(ym<521)){retArr.push(8); found=true;}          // close
    else if((xm>270)&&(xm<291)&&(ym>7)&&(ym<28)){retArr.push(9); found=true;}     // send
    else if((xm>65)&&(xm<(65+95))&&(ym>500)&&(ym<521)){retArr.push(10); found=true;}     // scatter
    else if((xm>162)&&(xm<(162+68))&&(ym>500)&&(ym<521)){retArr.push(11); found=true;}     // reset
    else if((xm>232)&&(xm<(232+39))&&(ym>500)&&(ym<521)&&(b5_type==1)){retArr.push(12); found=true;}     // aim

    Xidx=0;
    x=xl1;
    while((x<xl2)&&(found==false)){
        x2=x+r;
        x5=x-r;
        if((xm>=x5)&&(xm<=x2)){
            Yidx=0;
            y=yl1;
            while((y<yl2)&&(found==false)){
                y1=y-rcos30;
                y3=y+rcos30;
                if((ym>=y1)&&(ym<=y3)){
                    x4=x-rsin30;
                    x1=x+rsin30;
                    if((xm>=x4)&&(xm<=x1)) { found=true;   
                    } else {
                        y2=y;
                        y4=y3;
                        y5=y;
                        x6=x4;
                        x5=x-r;
                        y6=y1;
                        if((ym<=y2)&&(xm<=x4)&&(ym>=(xm*(y6-y5)/(x6-x5)))) { found=true;
                        } else {
                            if((ym>=y2)&&(xm<=x4)&&(ym<=(xm*(y4-y5)/(x4-x5)))){ found=true;                      
                            } else {
                                if((ym<=y2)&&(xm>=x1)&&(ym<=(xm*(y2-y1)/(x2-x1)))){ found=true;}
                                else {
                                    x3=x1;
                                    if((ym>=y2)&&(xm>=x1)&&(ym<=(xm*(y3-y2)/(x3-x2)))){ found=true;}
                                }
                            }
                        }
                    }                        
                }
                if(found){
                    if((Math.abs(b5_hitloc_aim_x-x)<5)&&((Math.abs(b5_hitloc_aim_y-y)<5))){var def=1;} else {var def=0; }
                    retArr.push(show_hex[(Yidx*8)+Xidx],x,y,Xidx,Yidx,def);
                }
                Yidx++;;
                y+=rcos30*2;
            }
        }
        Xidx+=2;
        x+=rsin30*6;
    }
    
    Xidx=1;
    x=xl1+(rsin30*3);
    while((x<xl2)&&(found==false)){
        x2=x+r;
        x5=x-r;
        if((xm>=x5)&&(xm<=x2)){
            Yidx=0;
            y=yl1+rcos30;
            while((y<yl2)&&(found==false)){
                y1=y-rcos30;
                y3=y+rcos30;
                if((ym>=y1)&&(ym<=y3)){
                    x4=x-rsin30;
                    x1=x+rsin30;
                    if((xm>=x4)&&(xm<=x1)) { found=true; }
                    else {
                        y2=y;
                        y4=y3;
                        y5=y;
                        x6=x4;
                        x5=x-r;
                        y6=y1;
                        if((ym<=y2)&&(xm<=x4)&&(ym>=(xm*(y6-y5)/(x6-x5)))) {found=true;}
                        else {
                            if((ym>=y2)&&(xm<=x4)&&(ym<=(xm*(y4-y5)/(x4-x5)))){ found=true;}
                            else {
                                if((ym<=y2)&&(xm>=x1)&&(ym<=(xm*(y2-y1)/(x2-x1)))){ found=true;}
                                else {
                                    x3=x1;
                                    if((ym>=y2)&&(xm>=x1)&&(ym<=(xm*(y3-y2)/(x3-x2)))){ found=true;}
                                }
                            }
                        }
                    }                                            
                }
                if(found){
                    if((Math.abs(b5_hitloc_aim_x-x)<5)&&((Math.abs(b5_hitloc_aim_y-y)<5))){var def=1;} else {var def=0; }
                    retArr.push(show_hex[(Yidx*8)+Xidx],x,y,Xidx,Yidx,def);
                }
                Yidx++;;
                y+=rcos30*2;
            }
        }
        Xidx+=2;
        x+=rsin30*6;
    }
    if(found==false){
      retArr.push(-1);
    }
    return retArr;
}

function drawHexs(r,wid,col,x1,y1,x2,y2){
                      //      1 2 3 4 5 6 7 8
    var show_hex = new Array (0,0,0,1,1,1,0,0,
                              0,1,1,1,1,1,1,1,
                              1,1,1,1,1,1,1,1,
                              1,1,1,1,1,1,1,1,
                              1,1,1,1,1,1,1,1,
                              1,1,1,1,1,1,1,1,
                              1,1,1,1,1,1,1,1,
                              1,1,1,1,1,1,1,1,
                              1,1,1,1,1,1,1,1,
                              1,1,1,1,1,1,1,1,
                              1,1,1,1,1,1,1,1,
                              1,1,1,1,1,1,1,0,
                              0,1,0,1,0,0,0,0);
    
    var x;
    var y;
    
    var Xidx=0;
    var Yidx=0;
    
    var sin30=Math.sin(Math.PI/6);
    var cos30=Math.cos(Math.PI/6);

    var rsin30=r*sin30;
    var rcos30=r*cos30;
    
    Xidx=0;
    for(x=x1;x<x2;x+=(rsin30*6)){
        Yidx=0;
        for(y=y1;y<y2;y+=(rcos30*2)){
            if(show_hex[(Yidx*8)+Xidx]==1){drawHex(x,y,r,col,wid,0);}
            Yidx++;;
        }
        Xidx+=2;
    }
    
    Xidx=1;
    for(x=x1+(rsin30*3);x<x2;x+=(rsin30*6)){
        Yidx=0;
        for(y=y1+rcos30;y<y2;y+=(rcos30*2)){
            if(show_hex[(Yidx*8)+Xidx]==1){drawHex(x,y,r,col,wid,0);}
            Yidx++;;
        }
        Xidx+=2;
    }

}

function drawHex(x,y,r,col,wid,typ){
   var drawingCanvas = document.getElementById('myDrawing');       // Check the element is in the DOM and the browser supports canvas

   if(drawingCanvas.getContext) {
       var sin30=Math.sin(Math.PI/6);
       var cos30=Math.cos(Math.PI/6);
       
       var rsin30=r*sin30;
       var rcos30=r*cos30;
       
       var x6=x-rsin30;
       var y6=y-rcos30;
       var x1=x+rsin30;
       var y1=y6;      
       var x2=x+r;
       var y2=y;
       var x3=x1;
       var y3=y+rcos30;
       var x4=x6;
       var y4=y3;
       var x5=x-r;
       var y5=y2;
     
       var context = drawingCanvas.getContext('2d');   //Canvas commands go here
       context.strokeStyle = col;
       context.lineWidth=wid;
       context.beginPath();
       context.moveTo(x1,y1);
       context.lineTo(x2,y2);
       context.lineTo(x3,y3);
       context.lineTo(x4,y4);
       context.lineTo(x5,y5);
       context.lineTo(x6,y6);
       context.closePath();
       context.stroke();
    }    
}
//////////////////////////////////////////////////////////////////////////////////////////////
function B5_target_change(e) {
    ctrlhandleTarget(e);
    var keynum;
    
    if(window.event){
        keynum = e.keyCode;
    }else if(e.which){
        keynum = e.which;
    }
    if((keynum==13)&&(LesEnableInput("terning")==true)) {
        isEnter(e);
        tfocus_terning=setTimeout(function() { document.getElementById('terning').focus(); },100);
    }

    var Txt="";
    switch(Les("target")) {
        case '2': Txt="Trivial"; break;
        case '3': Txt="Easy"; break;
        case '4': Txt="Easy-Basic"; break;
        case '5': Txt="Basic"; break;
        case '6': Txt="Basic-Average"; break;
        case '7': Txt="Average"; break;
        case '8': Txt="Average-Tricky"; break;
        case '9': Txt="Tricky"; break;
        case '10': Txt="Tricky*"; break;
        case '11': Txt="Difficult"; break;
        case '12': Txt="Difficult*"; break;
        case '13': Txt="Difficult-Very Difficult"; break;
        case '14': Txt="Very Difficult*"; break;
        case '15': Txt="Very Difficult"; break;
        case '16': Txt="Very Difficult-Next/Imp."; break;
        case '17': Txt="Next/Imp."; break;
        case '18':
        case '19':
        case '20':
        case '21': Txt="Next/Imp.-Miraculous"; break;
        case '22':
        case '23':
        case '24': Txt="Miraculous-Next/Imp."; break;
        case '25': Txt="Miraculous";
        case '26': Txt="Miraculous*";
    }
    document.getElementById("B5_target_txt").innerHTML=Txt;

    return false;
}

