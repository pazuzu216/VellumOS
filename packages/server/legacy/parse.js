function isNumber(n) {
  return !isNaN(parseFloat(n)) && isFinite(n);
}
function isNumeric(str) {
  if (typeof str != "string") return false // we only process strings!
  return !isNaN(str) && // use type coercion to parse the _entirety_ of the string (`parseFloat` alone does not do this)...
         !isNaN(parseFloat(str)) // ...and ensure strings of whitespace fail
}
function parse_removespace(text) {
// Remove spaces in string
   var res='';
   if(text) {
	   res=text.replace(/\s/g, '');
   }
   return res;
}
function parse_get_default_dice(system) {
// Returns defualt dice for system number system, or 6 if it failes.
   var res=6;
   if(system) {
     if(isNumber(system)) {
		 if((system>=0)&&(system<12)) {
			 //                            generelt d6 gurps mutant tl b5 wod wodv2 loop m0 labyrinth ss
			 var system_dice  = new Array (     6  ,6 ,  6  ,  100 ,20,6 ,10 ,10   ,6   ,6       ,6   ,6);

			 res=system_dice[system];
	     }
     }
   }
   return res;
}
function parse_add_dice_type(text,system) {
// converts 3t or 8d to default dice, i.e 3t6 or 6d6 for D6. And turns t6 into 1t6.
   var def_dice=parse_get_default_dice(system);                         // Get default dice for system, what dice type it is if not specified.
   var res='';
   if(text) {
	   res=text.replace(/(d)(?=\W)(?=[^"^']*(("|')[^"^')]*("|')[^"^']*)*$)/g, 'd'+def_dice);        // Replace d og 45d with d6 and 45d6 or whatever the systems default is, ignoring text in quotes.
	   res=res.replace(/(t)(?=\W)(?=[^"^']*(("|')[^"^')]*("|')[^"^']*)*$)/g, 't'+def_dice);         // As above but for scandiavian t instead of d.
	   res=res.replace(/(?<=[^\d])(d)(?=\d)(?=[^"^']*(("|')[^"^')]*("|')[^"^']*)*$)/g, '1d');       // As above but adds 1 in front if it is a single dice, ingnoring text in quites.
	   res=res.replace(/(?<=[^\d])(t)(?=\d)(?=[^"^']*(("|')[^"^')]*("|')[^"^']*)*$)/g, '1t');       // As above but for scandinavian t insted of d.
   }
   return res;
}
function parse_slice_dice(text,system) {
// Deler opp input terning stringen i en serie StringLists.
// tSL inneholder ternings verdiene 1d20, 5d30 osv.
// ttSL en liste over type ternigen d20,d30 osv.
// aSL liste over matematiske utrykk.
//
// inputs
// text - ternings string.
// system - number of system.
//
// returns mutidimentional array
// [0] - elements [0][0...] Terning strings. 1d6+2+sin(1d10)+2d10 f.eks blir 1d6,2d10
// [1] - elements [1][0...] terningene. 6,10,10
// [2] - elements [2][0...] matte '',+2,+sin(1d10)

   var org_text=text;
   var defaultT=parse_get_default_dice(system);                         // Returns defualt dice for system number system, or 6 if it failes.
  // text=parse_add_dice_type(parse_removespace(org_text),system);

   var tSL=new Array();                                                 // Terning strings. 1d6+2+sin(1d10)+2d10 f.eks blir 1d6,2d10
   var ttSL=new Array();                                                // terningene. 6,10,10
   var aSL=new Array();                                                 // matte '',+2,+sin(1d10)
   var tmp='';
   var nivo=0;                                                          // starter med matte strings.
   var last_c=String.fromCharCode(0);
   var c='';
   var tType='';
   var last_c='';
   var t;
   aSL.push('');

   for(t=0;t<text.length;t++) {                                        // Parser igjennom alle verdiene inn-string fra over (pussaopp terning string med default terning).
      c=text[t];                                                        // Charater string for charteren pos t i terning string.
      switch(nivo) {
        case 0:                                                         // nivå 0 Håntere matte tegn, om det ikke er et matte tegn så går
                                                                        // den til nivå 2 for tegn etter t, eller 1 for tegn før t.
                                                                        // henter tegnene fram til og med d/t, inni tSL lista, spesiall
                                                                        // tegn havner i aSL listas siste pos.
             tType='';                                                  // Null stiller terning typen. (Vi starter å lete her så det passer.)
             if((isNumeric(c)) || (((c.toLowerCase()=='t')||(c.toLowerCase()=='d'))&&(isNumeric(last_c)||(last_c==String.fromCharCode(0))))) {  // t pos er enten d/t eller et tall.
               tSL.push(c);                                             // plaserer d/t i tSL lista. Eller plaserer tallet i tSL lista.
               if(((c.toLowerCase()=='t')||(c.toLowerCase()=='d'))&&(isNumeric(last_c)||(last_c==String.fromCharCode(0)))) {  // t pos er d/t.
                   nivo+=2;                                             // går til nivå 2, tegn etter d/t.
               } else {                                                 // t pos er et tall.
                   nivo++;                                              // går til nivå 1, tegn før d/t.
               }
             } else {                                                   // t pos er verken d/t eller et tall.
                 if(tSL.length==0) { tSL.push(''); }                    // Er det ingen verdier i tSL lista, legg til en blank verdi.
                 aSL[aSL.length-1]+=c;                                  // Leggtill spesiall tegnet i c (pos t) på stringen i siste pos i aSL lista.
             }
        break;
        case 1:                                                         // nivå 1 Hånterer tallene før d/t. Legger til et tall eller d/t
                                                                        // på sluten av siste tSL string, d/t går til nivå 2. Spesiall
                                                                        // tegn legges sist i aSLs siste streng,
                                                                        // og går til 0 og null stiller tSL allay?
             if(isNumeric(c)) {                                         // posisjon t er et tall
                tSL[tSL.length-1]+=c;                                   // legg till tallet i tSL listas siste string.
             } else if(((c.toLowerCase()=='t')||(c.toLowerCase()=='d'))&&(isNumeric(last_c)||(last_c==String.fromCharCode(0)))) { // posisjon t er d/t
                tSL[tSL.length-1]+=c;                                   // legg till d/t i tSL listas siste string.
                nivo++;                                                 // gå til nivå 2, tegn etter d/t.
             } else {                                                   // posisjon t ikke d/t eller et tall, vi tror dette er matematik, ting skal i aSL.
               aSL[aSL.length-1]+=tSL[tSL.length-1]+c;                  // Leggtill spesiall tegnet i c (pos t) på stringen i siste pos i aSL lista.
               if(tSL.length>1) { tSL.pop(); } else { tSL[tSL.length-1]=''; } // Slett verdien i tSL om det er bare en verdi, blank den.
               nivo=0;                                                  // gå til nivå 0, matte tegn.
             }
        break;
        case 2:                                                         // nivå 2, tegn etter d/t
             if(isNumeric(c)) {                                         // pos t er et tall.
                tSL[tSL.length-1]+=c;                                   // legg til tallet på slutten av siste tSL string.
                tType+=c;                                               // legg til ternings type i tType string, en terning kan være på mer enn 1 desimal, T20 feks.
             } else {                                                   // pos t er ikke et tall.
               if(tType=='') {                                          // dette tegnet etter d/t (behøver ikke å være det første tegnet etter d/t) er ikke et tall og vi har ingen info om vilen T det skal være.
                  tmp=c.toLowerCase();                                  // Henter ut pos t's tegn som string.
                  tc=String.fromCharCode(tmp[1]);                       // Henter ut pos t's tegn som char.
                  if(tc.toUpperCase()!=tc.toLowerCase()) {              // Tegnet er ikke et tall, men bokstav.. kan være tan eller noe. Antagelig mattematik, ting skal i aSL.
                     aSL[aSL.length-1]+=tSL[tSL.length-1]+c;            // Dette er antaelig en matte greie, legg til allt i tSL siste string og tegnet til aSL.
                     if(tSL.length>1) { tSL.pop(); } else { tSL[tSL.length-1]=''; } // Slett verdien i tSL om det er bare en verdi, blank den.
                     nivo=0;                                            // gå til nivå 0. Matte tegn.
                  } else {                                              // pos t er tall eller spesial tegn.
                     ttSL.push(defaultT);                               // Legg til default ternignen (fra system string over) til ttSL lista. Vi har ikke noen tType vi har funnet i søket vårt i terning stringen.
                     tSL[tSL.length-1]+=defaultT;                       // Legg til default terning i tSL, konvertere 1d+2 til 1d6+2 feks.
                     aSL.push(c);                                       // legg til speisall tegnet vi har på pos t til aSL.
                     nivo=0;                                            // Gå til nivå 0, matte tegn.
                  }
               } else {                                                 // Vi har funnet ternings verdien d20 feks (20 feks) i terning stringen.
                  ttSL.push(tType);                                     // Legg til terningen i ttSL lista.
                  if((tSL.length==1)&&(aSL[0]=='')) { aSL[0]=c; }       // Om det bare er en terning string og det ikke er noen matte strenger i pos 0 i aSL legg denne til matte string aSL pos 0.
                  else aSL.push(c);                                     // legge til matte strings.
                  nivo=0;                                               // nivå 0, matte strings.
               }
             }
        break;

       }
       last_c=c;                                                        // Lager siste charcter så vi kan sjekke om det er et tall foran t/d.
   }

   if(nivo>0) {                                                         // tall før eller etter d/t
      if(tType=='') {                                                   // ukjent ternings type
         tmp=c.toLowerCase();                                           // Henter ut pos t's tegn som string.
         tc=String.fromCharCode(tmp[1]);                                // Henter ut pos t's tegn som char.
         if((tc.toUpperCase()!=tc.toLowerCase())||(nivo==1)) {           // Vi er i nivå 1 (før d/t) eller en bokstav.
             if((nivo==2)&&((c.toLowerCase()=='t')||(c.toLowerCase()=='d'))) { // vi er i nivå 2 (etter d/t) og det er en bokstav i det siste tegnet.
                 tSL[tSL.length-1]+=defaultT;                           // Legg til default terning på sluten av tSL liste siste string.
                 ttSL.push(DefaultT);                                   // legg til default ternign til ttSL liste.
             } else {                                                   // IKKE nivå 2 (etter d/t) og det er en bokstav i det siste tegnet.
                 aSL[aSL.length-1]+=tSL[tSL.length-1];                  // Vi sister på en matte string i ternings stringen, flytt til tSL.
                 if(tSL.length>1) { tSL.pop(); } else { tSL[tSL.length-1]=''; } // Slette siste terning string, forde det er en matte string.
             }
         } else {                                                       // siste teng er ikke en bokstav eller i Nivå 1.
             ttSL.push(defaultT);                                       // Ternings type er da default for tType er blank vi har ikke funnet noe annet.
             tSL[tSL.length-1]+=defaultT;                               // legg ternings typen til ternings string tSL, på slutten av siste string.
         }
      } else {
         ttSL.push(tType);                                              // Vi har noe i tType, som ikke er brukt... legg det i ttSL liste av terninger.
      }
   }

// Sjekker om vi har glemt å skrive 1 forann d/t, eller algoritma over har glemt det.
   for(t=0;t<tSL.length;t++) {                                          // Gå igjennom ternings verdier 3d10 osv.
       if(tSL[t]!='') {                                                 // robusthets sjekk.
		  c=tSL[t][0].toLowerCase;
          if((c=='t')||(c=='d')) {                                      // starter verdien med d/t vi har glemt 1.
              tSL[t]='1'+tSL[t];
          }
       }
   }

   return [tSL,ttSL,aSL];
}
function parse_RemoveComment(text) {
// Remove qouted parts in string
   var res='';
   if(text) {
      res=text.replace(/"[^"]+"|'[^']+'/g, '');
   }
   return res;
}
function parse_Get_Dice_Number(text,system) {
// gets the number of dice to role
   var res='';
   if(text)
	   switch(system) {
			case 9: /*m0*/
      case 11: /*ss*/
				res=text.match(/\d+(?=[tdeyfgpb])/gi);
				if(!res) res='1';
				break;
			default:
				res=text.match(/\d+(?=[td])/gi);
				if(!res) res='1';
	   }
   return res;
}
function parse_Get_Dice_Type(text,system) {
// gets the type of dice to role
   var res='';
   if(text)
	   switch(system) {
			case 9: /*m0*/
      case 11: /*ss*/
				res=text.match(/(?<=[tdeyfgpb])\d*/gi);
				if(res=='') res=parse_get_default_dice(system);
				break;
			default:
				res=text.match(/(?<=[td])\d*/gi);
				if(res=='') res=parse_get_default_dice(system);
	   }
   return res;
}
function parse_Get_Dice_Letter(text,system) {
// 1d6 or 1t6, get t or d
   var res='';
   if(text) {
	   switch(system) {
			case 9: /*m0*/
      case 11: /*ss*/
				res=text.match(/(d|t|e|y|f|g|p|b)/gi);
				if(!res) res='d';
				break;
			default:
				res=text.match(/(d|t)/gi);
				if(!res) res='d';
	   }
   }
   return res;
}
function parse_push_single(dice,system,results,no,nodef) {
// For pushing a single dice sett, like 5d6
// inputs
//   dice: the dice roled, like 10t12
//   system: number of the system, for default dice type
//   results: array containing the results of the last dice role, like 1,4,2 for 3d6
//   no: dict of values that alowed to push, usealy de higest and mayby the lowest value. The key is the dice letter.
//   nodef: dict of values that values in no is replced with, typicaly 1=0 and 6=1. The keys are the dice letters.
// result:
//   New ting to role, som maybe (1d6+1+1t6+6), if you roled 4d6 and gott 2,1,5,6 and you are not aloved to rerole 1 and 6.
  var num=parse_Get_Dice_Number(dice,system);
  var letter=parse_Get_Dice_Letter(dice,system);
  var ll=letter[0].toLowerCase();
  var type=parse_Get_Dice_Type(dice,system);
  var res='';
  if(results.length>0) {
    if((results.length==num)&&(num>0)) {
      var dice_cnt=0;
      var const_cnt=0;
      for (const element of results) {
        if(no[ll].includes(parseInt(element))) {
          const_cnt+=nodef[ll][no[ll].indexOf(parseInt(element))];
        } else { dice_cnt++; }
      }
      if((dice_cnt!=0)||(const_cnt!=0)) {
        var dice_str='';
        var const_str='';
        var divider_str='';
        if(dice_cnt!=0) dice_str=dice_cnt+letter+type;
        if(const_cnt!=0) const_str=const_cnt;
        if((dice_cnt!=0)&&(const_cnt>0)) {
          res='('+dice_str+'+'+const_str+')';
        } else
          if((dice_cnt!=0)&&(const_cnt<0)) {
            res='('+dice_str+const_str+')';
          } else { res=dice_str+const_str; }
      } else res='0';
    }
  }
  return res;
}
function parse_Get_oldresults(n,system,user) {
// Returns earlyer roles in arrays.
// Input:
//  n - role to return 0=newest, 1=second newsest and so on.
//  system - system number to return.
//  user - to return data for
// results
//  array [role,res_dice_array,res_val_array]
//  role - string containing the string send to the server. Like 3d6"my skill"+1.
//  dice_array - dice roled in order. 3d6+1d6-10d6 would be 3d6,1d6,10d6
//  dice_val - two dimensonal array containing the results of the roles 2d6+1d6 would be [3,5],[4]
//  Any text in comments
//  time stamp
// Fummel/Impail/null
   var res_val_array=[];
   var res_dice_array=[];
   var role;
   var res='0';
   var comments=[];
   var len=idice.lengthraw();
   var time='';
   var date=new Date();
   var ImpFum=null;
   if(len>0) {
	   var t=len-1;
     if(t==0) t=1;
	   var loop=true;
	   while(loop) {
        
        if((idice.readsystem(t)==system)&&(idice.readcommand(t)==0)&&(idice.isError(t)==false)&&(idice.readbruker(t)==user)) {
  				if(n--==0) {
             loop=false;
             //const regex2 = /(?<=( = ))\d(?=([ ]$))/gm;
             const regex2=/(?<=([ ]{0,1}=[ ]{0,1}))-?[\d\.]+(?=([ ]{0,1}(|Impail!|Fummel!)$))/i;
             const regex3=/(^.*(?=([=])(.*)([=])))|(^.*(?=([=])))/;
             const regex4 = /^[^-]+/;
             var readres=parse_RemoveComment(idice.readresultat(t)).trim();
             
             ImpFum=readres.match(/(Impail|Fummel)/i);
             if(Array.isArray(ImpFum)) ImpFum=ImpFum[0];
             res=readres.match(regex2);
             //console.log(res);
             if(Array.isArray(res)) res=res[0];
             role=readres.match(regex3);
             if(Array.isArray(role)) role=role[0];
             const regex = /(?<=(["']\b))(?:(?=(\\?))\2.)*?(?=\1)/gm;

             time=idice.readraw(t).match(regex4);
             if(Array.isArray(time)) time=time[0];
             var day=time.match(/(?<=\d#)\d+(?=\/)/);
             var mnt=time.match(/(?<=\d#\d\d\/)\d+(?=\/)/);
             var yr=time.match(/(?<=\d#\d\d\/\d\d\/)\d+(?= )/);
             var hr=time.match(/(?<=\d#\d\d\/\d\d\/\d\d\d\d )\d+(?=:)/);
             var min=time.match(/(?<=\d#\d\d\/\d\d\/\d\d\d\d \d\d:)\d+(?=:)/);
             var sec=time.match(/(?<=\d#\d\d\/\d\d\/\d\d\d\d \d\d:\d\d:)\d+(?=,)/);
             var ms=time.match(/(?<=\d#\d\d\/\d\d\/\d\d\d\d \d\d:\d\d:\d\d,)\d+/)
             if(Array.isArray(day)) day=day[0];
             if(Array.isArray(mnt)) mnt=mnt[0];
             if(Array.isArray(yr)) yr=yr[0];
             if(Array.isArray(hr)) hr=hr[0];
             if(Array.isArray(min)) min=min[0];
             if(Array.isArray(sec)) sec=sec[0];
             if(Array.isArray(ms)) ms=ms[0];
             date.setFullYear(yr);
             date.setMonth(mnt-1,day);
             date.setHours(hr, min, sec, ms);

             comments=idice.readresultat(t).match(regex);
             if(comments==null) comments=[];
             var res_str='.'+idice.readraw(t).match(/(?<=\|).*(?= # )/g)+'.';
             var res_val=res_str.match(/(?<=\:)[\d,]*(?=(\.|,\dd))/gi);
             if(res_val) {
               for(const element of res_val)
                 res_val_array.push(element.match(/[^,]+/g));
               res_dice_array=res_str.match(/(?<=[\.|,])[^\.|,]*(?=\:)/gi);
             }
          }
			  }
			  t--;
			  if(t<0) loop=false;
	   }
   }

   return [role,res_dice_array,res_val_array,comments,res,date,ImpFum];
}
function loopMath(tSL,ttSL,aSL) {
// dice math for loop-system, like 3t6-1t6+3-1 is 2t6+2
// Input
//    tSL  Dice strings. 1d6+2+sin(1d10)+2d10 turns into 1d6,2d10
//    ttSL The dice used. 6,10,10
//    aSL  math '',+2,+sin(1d10)
// Output
//    Returns the inputs with the results of the math.
   var AllTdefaultType=true;
   for(const element of ttSL)
	   if(element!=6) AllTdefaultType=false;
   if(AllTdefaultType) {
      var dice_tmp='';
      var math_tmp='';
      var dice_letter='t';
      var tmp='';
      var t;
      var NrT='';
      for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
          if(t<aSL.length) tmp=aSL[t]; else tmp='';
          NrT='';
          if(t<tSL.length)
            if(tSL[t]!='') {
              NrT=parse_Get_Dice_Number(tSL[t],0);
              dice_letter=parse_Get_Dice_Letter(tSL[t],8);
            }
		  dice_tmp+=tmp.replace(/\d/g,'0')+NrT.toString();
		  math_tmp+=tmp+NrT.toString().replace(/\d/g,'0');
	  }
    var dice_tmp_pre=dice_tmp;
	  dice_tmp=eval(dice_tmp);
	  math_tmp=eval(math_tmp);
    if((dice_tmp_pre!='0')&&(dice_tmp<1)) { dice_tmp=1; }
	  if(dice_tmp==0) {
        tSL=[''];
        aSL=[math_tmp];
        ttSL=[''];
      } else if(dice_tmp<0) {
        if(math_tmp>=0) math_tmp='+'+math_tmp;
        tSL['',dice_tmp+dice_letter+'6'];
        if(math_tmp==0) aSL=['-','']; else aSL=['-',math_tmp];
        ttSL=['6'];
      } else {
        if(math_tmp>=0) math_tmp='+'+math_tmp;
        tSL=[dice_tmp+dice_letter+'6'];
        if(math_tmp==0) aSL=[]; else aSL=['',math_tmp];
        ttSL=['6'];
      }
   }
   return [tSL,ttSL,aSL];
}
function parse_Get_push(n,system,user,mod) {
// Get old role, and change it to a push role.
// 3d6= (1+4+6)= 1, pushed: (1d6+1d6+1)
// Input
//  n - role to return 0=newest, 1=second newsest and so on.
//  system - system number to return.
//  user: user name
//  mod: modifyer to push, dice modifier
// Results
//  Returns pushed string
   switch(system) {
	    case 3: /*Mutant1989*/
			var dtypes=[['d','t']];
			var no=   {d:[100],t:[100]};
			var nodef={d:[100],t:[100]};
			break;
	    case 4: /*tl*/
			var dtypes=[['d','t']];
			var no=   {d:[20],t:[20]};
			var nodef={d:[20],t:[20]};
			break;
	    case 1: /*d6*/
	    case 2: /*gurps*/
	    case 5: /*b5*/
			var dtypes=[['d','t']];
			var no=   {d:[6],t:[6]};
			var nodef={d:[6],t:[6]};
			break;
	    case 6: /*WoD*/
	    case 7: /*WoDv2*/
			var dtypes=[['d','t']];
			var no=   {d:[10],t:[10]};
			var nodef={d:[10],t:[10]};
			break;
	    case 8: /*loop*/
			var dtypes=[['d','t']];
			var no=   {d:[6],t:[6]};
			var nodef={d:[1],t:[1]};
			break;
	    case 9: /*m0*/
			var dtypes=[['d','t'],['e','y'],['f','g'],['p','b']];
			var no=   {d:[0],t:[0],e:[1,6],y:[1,6],f:[6],g:[6],p:[1,6],b:[1,6]};
			var nodef={d:[0],t:[0],e:[0,1],y:[0,1],f:[1],g:[1],p:[0,1],b:[0,1]};
			break;
	    case 11: /*ss*/
			var dtypes=[['d','t'],['e','y'],['f','g'],['p','b']];
			var no=   {d:[6,7,8,9,10,11,12],t:[6,7,8,9,10,11,12],e:[1,6],y:[1,6],f:[6],g:[6],p:[1,6],b:[1,6]};
			var nodef={d:[1,1,2,2,3,3,4],t:[1,1,2,2,3,3,4],e:[0,1],y:[0,1],f:[1],g:[1],p:[0,1],b:[0,1]};
			break;
		default:
			var dtypes=[['d','t']];
			var no=   {d:[6],t:[6]};
			var nodef={d:[1],t:[1]};
   }
   var res='';
   var ldice=parse_Get_oldresults(n,system,user);
   var lold_role=parse_add_one(ldice[0],system);
   var lold_values=ldice[2];
   var lold_comments=ldice[3];
   var lold_res=ldice[4];
   var lold_clean_role=parse_RemoveComment(lold_role).trim();
   var lold_sliced=parse_slice_dice(lold_clean_role,system,dtypes);
	// returns mutidimentional array
    // [0] - elements [0][0...] Dice as string. 1d6+2+sin(1d10)+2d10 f.eks blir 1d6,1d10,2d10
    // [1] - elements [1][0...] dice. 6,10,10
    // [2] - elements [2][0...] math +2+sin(,)+
    // [3] - elements [3][0...] dice letter. d,d,d
    // [4] - elements [4][0...] dice type. 0,0,0
   var tSL=lold_sliced[0];
   var ttSL=lold_sliced[1];
   var aSL=lold_sliced[2];
   var tSLl=lold_sliced[3];
   var tSLt=lold_sliced[4];

   if(system==8) {
      lold_sliced=loopMath(tSL,ttSL,aSL);
      tSL=lold_sliced[0];
      ttSL=lold_sliced[1];
      aSL=lold_sliced[2];
      var t;
      var c=0;
      for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
   	   if((t<aSL.length)&&(aSL[t])) res+=aSL[t];
   	   if((t<tSL.length)&&(c<lold_values.length)&&(tSL[t]!=''))
   		   res+=parse_push_single(tSL[t],system,lold_values[c++],no,nodef);
      }
      lold_sliced=parse_slice_dice(res,system,dtypes);
      tSL=lold_sliced[0];
      ttSL=lold_sliced[1];
      aSL=lold_sliced[2];
      tSLl=lold_sliced[3];
      tSLt=lold_sliced[4];
   } else if (system==9) {
       lold_sliced=M0Math(tSL,ttSL,aSL,[['e','y'],['f','g'],['p','b']],'6',['d','t']);

       tSL=lold_sliced[0];
       ttSL=lold_sliced[1];
       aSL=lold_sliced[2];
       if((tSL.length==0)&&(ttSL.length==0)&&(aSL.length>0))
         if(aSL[0].indexOf('Syntax error')==0) {
           var nstr=''
           if(n>0) nstr=n;
           return '"press '+nstr+' '+lold_role+':"'+aSL[0];
        }
       var t;
       var c=0;
       var res='';
       for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
        if((t<aSL.length)&&(aSL[t])) res+=aSL[t];
        if((t<tSL.length)&&(tSL[t]!=''))
          res+=tSL[t];
       }
       res=res.replace(/\s/g, '');
       if(res.length>0)
         if(res[0]=='+') res=res.substring(1);
       lold_sliced=parse_slice_dice(res,system,[['d','t'],['e','y'],['f','g'],['p','b']]);
       tSL=lold_sliced[0];
       ttSL=lold_sliced[1];
       aSL=lold_sliced[2];
       tSLl=lold_sliced[3];
       tSLt=lold_sliced[4];
       var t;
       var c=0;
       res='';
       for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
    	   if((t<aSL.length)&&(aSL[t])) res+=aSL[t];
         if(Array.isArray(lold_values[c]))
    	    if((t<tSL.length)&&(0<lold_values[c].length)&&(tSL[t]!=''))
    		    res+=parse_push_single(tSL[t],system,lold_values[c++],no,nodef);
       }
       //if((lold_res>0)&&(res!='')) res+='+'+lold_res; else res+=lold_res;
      } else if (system==11) {
        lold_sliced=SSMath(tSL,ttSL,aSL,[['e','y'],['f','g'],['p','b'],['d','t']],['6','8','10','12'],[]);
        tSL=lold_sliced[0];
        ttSL=lold_sliced[1];
        aSL=lold_sliced[2];
        if((tSL.length==0)&&(ttSL.length==0)&&(aSL.length>0))
          if(aSL[0].indexOf('Syntax error')==0) {
            var nstr=''
            if(n>0) nstr=n;
            return '"press '+nstr+' '+lold_role+':"'+aSL[0];
         }
        var t;
        var c=0;
        var res='';
        for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
         if((t<aSL.length)&&(aSL[t])) res+=aSL[t];
         if((t<tSL.length)&&(tSL[t]!=''))
           res+=tSL[t];
        }
        res=res.replace(/\s/g, '');
        if(res.length>0)
          if(res[0]=='+') res=res.substring(1);
        lold_sliced=parse_slice_dice(res,system,[['d','t'],['e','y'],['f','g'],['p','b']]);
        tSL=lold_sliced[0];
        ttSL=lold_sliced[1];
        aSL=lold_sliced[2];
        tSLl=lold_sliced[3];
        tSLt=lold_sliced[4];
        var t;
        var c=0;
        res='';
        for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
          if((t<aSL.length)&&(aSL[t])) res+=aSL[t];
          if(Array.isArray(lold_values[c]))
           if((t<tSL.length)&&(0<lold_values[c].length)&&(tSL[t]!=''))
             res+=parse_push_single(tSL[t],system,lold_values[c++],no,nodef);
        }
    } else {
     var t;
     var c=0;
     res='';
     for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
  	   if((t<aSL.length)&&(aSL[t])) res+=aSL[t];
       if(Array.isArray(lold_values[c]))
  	    if((t<tSL.length)&&(0<lold_values[c].length)&&(tSL[t]!=''))
  		    res+=parse_push_single(tSL[t],system,lold_values[c++],no,nodef);
     }
   }
   if(mod) res+=mod;
   var nstr=''
   if(n>0) nstr=n;
   lold_role=lold_role.replace(/\"/g, '');
   switch(system) {
	    case 9: /*m0*/
      case 11: /*ss*/
  			var comment='';
//        const regex_comment = /([a-z]=-\d+)(,[a-z]=-\d+){0,1}/mgi;
        const regex_comment=/([a-z]=-\d+)(, [a-z]=-\d+){0,1}$/mgi;
        if((lold_comments!=null)&&(lold_comments!=undefined)&&(lold_comments.length>0)) {
          comment=String(lold_comments).match(regex_comment);
          //console.log('lold_comments:'+String(lold_comments));
        }else
          comment=[];
          if(Array.isArray(comment)) {
            if((comment[comment.length-1]!='')&&(comment[comment.length-1]!=undefined)) comment=' ('+comment[comment.length-1]+')';
            else comment='';
          } else comment='';
          res='"press '+nstr+' '+lold_role+' = '+lold_res+comment+':"'+res;
          //console.log('res:'+res);
			break;
		default:
      res='"press '+nstr+' '+lold_role+':"'+res;
   }
   const regex = / {2,}/g;
   res=res.replace(regex, ' ');
   return res;
}
function parse_slice_dice(text,system,darr) {
// Deler opp input terning stringen i en serie StringLists.
// tSL inneholder ternings verdiene 1d20, 5d30 osv.
// ttSL en liste over type ternigen d20,d30 osv.
// aSL liste over matematiske utrykk.
//
// inputs
// text - ternings string.
// system - number of system.
// darr - double array of types of dice letters
//        example: [['e','y'],['f','g'],['p','b']]
//                 this is 3 type of dice, with each type dice two
//                 diffrent possible letter alternativs.
//        there can be one charater or more in any group, and one or more groupes.
//        [['d']] one dice type fx 3d6.
//
// returns mutidimentional array
// [0] - elements [0][0...] Dice as string. 1d6+2+sin(1d10)+2d10 f.eks blir 1d6,1d10,2d10
// [1] - elements [1][0...] dice. 6,10,10
// [2] - elements [2][0...] math '',+2+sin(,)+
// [3] - elements [3][0...] dice letter. d,d,d
// [4] - elements [4][0...] dice type. 0,0,0

   var org_text=text;
   var defaultT=parse_get_default_dice(system);                         // Returns defualt dice for system number system, or 6 if it failes.
  // text=parse_add_dice_type(parse_removespace(org_text),system);

   var tSL=new Array();                                                 // Dice as string. 1d6+2+sin(1d10)+2d10 f.eks blir 1d6,1d10,2d10
   var ttSL=new Array();                                                // dice. 6,10,10
   var aSL=new Array();                                                 // math '',+2+sin(,)+
   var ttSLl=new Array();                                               // dice letter. d,d,d
   var ttSLt=new Array();                                               // dice type. 0,0,0

   var tmp='';
   var nivo=0;                                                          // start with math strings.
   var last_c=String.fromCharCode(0);
   var c='';
   var cl='';
   var tType='';
   var last_c='';
   var t;
   var tt;

   var letters=[];
   for(t=0;t<darr.length;t++)
	   letters=letters.concat(darr[t]);									// Get all posible dice letters

   aSL.push('');

   for(t=0;t<text.length;t++) {                                         // Parser igjennom alle verdiene inn-string fra over (pussaopp terning string med default terning).
      c=text[t];                                                        // Charater string for charteren pos t i terning string.
      cl=c.toLowerCase();                                               // Lowercase of c.
      switch(nivo) {
        case 0:                                                         // nivå 0 Håntere matte tegn, om det ikke er et matte tegn så går
                                                                        // den til nivå 2 for tegn etter t, eller 1 for tegn før t.
                                                                        // henter tegnene fram til og med d/t, inni tSL lista, spesiall
                                                                        // tegn havner i aSL listas siste pos.
             tType='';                                                  // Null stiller terning typen. (Vi starter å lete her så det passer.)
             if(isNumeric(c) || (letters.includes(cl)&&(isNumeric(last_c)||(last_c==String.fromCharCode(0))))) {  // t pos er enten d/t eller et tall.
               if(tSL[tSL.length-1]=='') tSL[tSL.length-1]=c;
               else
               tSL.push(c);                                             // plaserer d/t i tSL lista. Eller plaserer tallet i tSL lista.
               if(letters.includes(cl)&&(isNumeric(last_c)||(last_c==String.fromCharCode(0)))) {  // t pos er d/t.
                   nivo+=2;                                             // går til nivå 2, tegn etter d/t.
               } else {                                                 // t pos er et tall.
                   nivo++;                                              // går til nivå 1, tegn før d/t.
               }
             } else {                                                   // t pos er verken d/t eller et tall.
                 if(tSL.length==0) { tSL.push(''); }                    // Er det ingen verdier i tSL lista, legg til en blank verdi.
                 aSL[aSL.length-1]+=c;                                  // Leggtill spesiall tegnet i c (pos t) på stringen i siste pos i aSL lista.
             }
        break;
        case 1:                                                         // nivå 1 Hånterer tallene før d/t. Legger til et tall eller d/t
                                                                        // på sluten av siste tSL string, d/t går til nivå 2. Spesiall
                                                                        // tegn legges sist i aSLs siste streng,
                                                                        // og går til 0 og null stiller tSL allay?
             if(isNumeric(c)) {                                         // posisjon t er et tall
                tSL[tSL.length-1]+=c;                                   // legg till tallet i tSL listas siste string.
             } else if(letters.includes(cl)&&(isNumeric(last_c)||(last_c==String.fromCharCode(0)))) { // posisjon t er d/t
                tSL[tSL.length-1]+=c;                                   // legg till d/t i tSL listas siste string.
                nivo++;                                                 // gå til nivå 2, tegn etter d/t.
             } else {                                                   // posisjon t ikke d/t eller et tall, vi tror dette er matematik, ting skal i aSL.
               aSL[aSL.length-1]+=tSL[tSL.length-1]+c;                  // Leggtill spesiall tegnet i c (pos t) på stringen i siste pos i aSL lista.
               if(tSL.length>1) { tSL.pop(); } else { tSL[tSL.length-1]=''; } // Slett verdien i tSL om det er bare en verdi, blank den.
               nivo=0;                                                  // gå til nivå 0, matte tegn.
             }
        break;
        case 2:                                                         // nivå 2, tegn etter d/t
             if(isNumeric(c)) {                                         // pos t er et tall.
                tSL[tSL.length-1]+=c;                                   // legg til tallet på slutten av siste tSL string.
                tType+=c;                                               // legg til ternings type i tType string, en terning kan være på mer enn 1 desimal, T20 feks.
             } else {                                                   // pos t er ikke et tall.
               if(tType=='') {                                          // dette tegnet etter d/t (behøver ikke å være det første tegnet etter d/t) er ikke et tall og vi har ingen info om vilen T det skal være.
                  tmp=c.toLowerCase();                                  // Henter ut pos t's tegn som string.
                  tc=String.fromCharCode(tmp[1]);                       // Henter ut pos t's tegn som char.
                  if(tc.toUpperCase()!=tc.toLowerCase()) {              // Tegnet er ikke et tall, men bokstav.. kan være tan eller noe. Antagelig mattematik, ting skal i aSL.
                     aSL[aSL.length-1]+=tSL[tSL.length-1]+c;            // Dette er antaelig en matte greie, legg til allt i tSL siste string og tegnet til aSL.
                     if(tSL.length>1) { tSL.pop(); } else { tSL[tSL.length-1]=''; } // Slett verdien i tSL om det er bare en verdi, blank den.
                     nivo=0;                                            // gå til nivå 0. Matte tegn.
                  } else {                                              // pos t er tall eller spesial tegn.
                     ttSL.push(defaultT);                               // Legg til default ternignen (fra system string over) til ttSL lista. Vi har ikke noen tType vi har funnet i søket vårt i terning stringen.
                     tSL[tSL.length-1]+=defaultT;                       // Legg til default terning i tSL, konvertere 1d+2 til 1d6+2 feks.
                     aSL.push(c);                                       // legg til speisall tegnet vi har på pos t til aSL.
                     nivo=0;                                            // Gå til nivå 0, matte tegn.
                  }
               } else {                                                 // Vi har funnet ternings verdien d20 feks (20 feks) i terning stringen.
                  ttSL.push(tType);                                     // Legg til terningen i ttSL lista.
                  //if((tSL.length==1)&&(aSL[0]=='')) { aSL[0]=c; }       // Om det bare er en terning string og det ikke er noen matte strenger i pos 0 i aSL legg denne til matte string aSL pos 0.
                  //else
                  aSL.push(c);                                     // legge til matte strings.
                  nivo=0;                                               // nivå 0, matte strings.
               }
             }
        break;

       }
       last_c=c;                                                        // Lager siste charcter så vi kan sjekke om det er et tall foran t/d.
   }

   if(nivo>0) {                                                         // tall før eller etter d/t
      if(tType=='') {                                                   // ukjent ternings type
         tmp=c.toLowerCase();                                           // Henter ut pos t's tegn som string.
         tc=String.fromCharCode(tmp[1]);                                // Henter ut pos t's tegn som char.
         if((tc.toUpperCase()!=tc.toLowerCase())||(nivo==1)) {           // Vi er i nivå 1 (før d/t) eller en bokstav.
             if((nivo==2)&&letters.includes(cl)) { // vi er i nivå 2 (etter d/t) og det er en bokstav i det siste tegnet.
                 tSL[tSL.length-1]+=defaultT;                           // Legg til default terning på sluten av tSL liste siste string.
                 ttSL.push(DefaultT);                                   // legg til default ternign til ttSL liste.
             } else {                                                   // IKKE nivå 2 (etter d/t) og det er en bokstav i det siste tegnet.
                 aSL[aSL.length-1]+=tSL[tSL.length-1];                  // Vi sister på en matte string i ternings stringen, flytt til tSL.
                 if(tSL.length>1) { tSL.pop(); } else { tSL[tSL.length-1]=''; } // Slette siste terning string, forde det er en matte string.
             }
         } else {                                                       // siste teng er ikke en bokstav eller i Nivå 1.
             ttSL.push(defaultT);                                       // Ternings type er da default for tType er blank vi har ikke funnet noe annet.
             tSL[tSL.length-1]+=defaultT;                               // legg ternings typen til ternings string tSL, på slutten av siste string.
         }
      } else {
         ttSL.push(tType);                                              // Vi har noe i tType, som ikke er brukt... legg det i ttSL liste av terninger.
      }
   }

// Sjekker om vi har glemt å skrive 1 forann d/t, eller algoritma over har glemt det.
   for(t=0;t<tSL.length;t++) {                                          // Gå igjennom ternings verdier 3d10 osv.
       if(tSL[t]!='') {                                                 // robusthets sjekk.
		  cl=tSL[t][0].toLowerCase;
          if(letters.includes(cl)) {                                      // starter verdien med d/t vi har glemt 1.
              tSL[t]='1'+tSL[t];
          }
       }
   }

   for(t=0;t<tSL.length;t++) {
       c=tSL[t].replace(/\d/g,'').toLowerCase();
       ttSLl.push(c);
       for(tt=0;tt<darr.length;tt++)
	       if(darr[tt].includes(c)) ttSLt.push(tt);
   }


   return [tSL,ttSL,aSL,ttSLl,ttSLt];
}
function parse_add_one(ldice,lsys) {
// If the number of dice i not specefied in a dice string, comments and pacees removed,
// is not specified sett it to 1. fx d10+1 is changed to 1d10+1
// If dice type the nummber after the letter is not specifed, it vil add the default dice
// fx d in Mutant is 1d100.
// Inputs
//   ldice - a dice string not containing spaces or comments. string
//   lsys - system  generelt d6 gurps mutant tl b5 wod wodv2 loop m0
// Returns
//   string of processed dice string.
	const regex9_1 = /((?<=[^a-z\d])|^)(?=([dteyfgpb]([^a-z]|$)))/ig;
	const regex9_6 = /(?<=([^a-z]|^)([dteyfgpb]))((?=([^a-z\d])|$))/ig;
	const regex10_1= /((?<=[^a-z\d])|^)(?=([dthl]([^a-z]|$)))/ig;
	const regex10_6= /(?<=([^a-z]|^)([dthl]))((?=([^a-z\d])|$))/ig;
	const regex_1 = /((?<=[^a-z\d])|^)(?=([dt]([^a-z]|$)))/ig;
	const regex_6 = /(?<=([^a-z]|^)([dt]))((?=([^a-z\d])|$))/ig;
	const subst1 = `1`;
	const subst6 = `6`;
	const subst10 = `10`;
	const subst20 = `20`;
	const subst100 = `100`;

	switch(lsys) {
	  case 0: // General
	  case 1: // D6
	  case 2: // Gurps
	  case 5: // B5
	  case 8: // loop
		var result = ldice.replace(regex_1, subst1);
		result = result.replace(regex_6, subst6);
		return result;
	    break;
	  case 3: // Mutant
		var result = ldice.replace(regex_1, subst1);
		result = result.replace(regex_6, subst100);
		return result;
	    break;
	  case 4: // TL
		var result = ldice.replace(regex_1, subst1);
		result = result.replace(regex_6, subst20);
		return result;
	    break;
	  case 6: // WoD
	  case 7: // WoDv2
		var result = ldice.replace(regex_1, subst1);
		result = result.replace(regex_6, subst10);
		return result;
	    break;
	  case 9: // mutant0
    case 11: //ss
		// The substituted value will be contained in the result variable
		var result = ldice.replace(regex9_1, subst1);
		result = result.replace(regex9_6, subst6);
		return result;
		  break;
    case 10: // Labyrinth
		var result = ldice.replace(regex10_1, subst1);
		result = result.replace(regex10_6, subst6);
    return result;
      break;
	}

//	return ldice.replace(new RegExp('/(?=(['+lletters+'][^a-z]))((?<=[^a-z\d])|^)/gi'), '1');
}
function SS_pre(ldice) {
  // Preprocesing of dice for Forbinden lands aka Svärdets Sång (SS)
  // e- egensakper, f- ferdigheter, p-pryl
  // y - Yellow dice, g - green dice, b - black dice.
  // ldice
  //    4y+3g+b+t12, string of dice

  // Cleans input of commented text and spaces and add 1 to fx d6 so it is 1d6, altså sett 1d to 1d6
    var lclean_dice=parse_add_one(parse_RemoveComment(ldice.replace(/\s/g, '')),11);
  
    // 11 system ss, d and t inclued for normal dice.
      var xSL=parse_slice_dice(lclean_dice,11,[['d','t'],['e','y'],['f','g'],['p','b']]);
    // returns mutidimentional array
      // [0] - elements [0][0...] Dice as string. 1d6+2+sin(1d10)+2d10 f.eks blir 1d6,1d10,2d10
      // [1] - elements [1][0...] dice. 6,10,10
      // [2] - elements [2][0...] math '',+2+sin(,)+
      // [3] - elements [3][0...] dice letter. d,d,d
      // [4] - elements [4][0...] dice type. 0,0,0
      lold_sliced=SSMath(xSL[0],xSL[1],xSL[2],[['e','y'],['f','g'],['p','b'],['d','t']],['6','8','10','12'],[]);
  
      tSL=lold_sliced[0];
      ttSL=lold_sliced[1];
      aSL=lold_sliced[2];
      var t;
      var c=0;
      var res='';
      for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
       if((t<aSL.length)&&(aSL[t])) res+=aSL[t];
       if((t<tSL.length)&&(tSL[t]!=''))
         res+=tSL[t];
      }
      if(res.length>0)
        if(res[0]=='+') res=res.substring(1);
      xSL=parse_slice_dice(res,11,[['d','t'],['e','y'],['f','g'],['p','b']]);
  
      var sub_res=[];
      var c=0;
      var tmp;
      for(var t=0;t<xSL[0].length;t++)
      if(xSL[0][t]!='') {
        tmp=xSL[0][t].match(/\d*(?=[a-z])/i);
        if(tmp=='') tmp=1;
        sub_res.push(tmp+'d'+xSL[1][c++]);
      }
    if(res.indexOf('Syntax error')==0)
      return ldice+'= '+res;
    else
     return sub_res.join('|')+'_'+ldice;
  }
  function Mutant0_pre(ldice) {
// e- egensakper, f- ferdigheter, p-pryl
// y - Yellow dice, g - green dice, b - black dice.
// ldice
//    4y+3g+b, string of dice
    // Cleans input of commented text and spaces and add 1 to fx d6 so it is 1d6
//	var lclean_dice=parse_add_one(parse_RemoveComment(parse_removespace(ldice)),9);
	var lclean_dice=parse_add_one(parse_RemoveComment(ldice.replace(/\s/g, '')),9);

	// 9 system m0, d and t inclued for normal dice.
    var xSL=parse_slice_dice(lclean_dice,9,[['d','t'],['e','y'],['f','g'],['p','b']]);
	// returns mutidimentional array
    // [0] - elements [0][0...] Dice as string. 1d6+2+sin(1d10)+2d10 f.eks blir 1d6,1d10,2d10
    // [1] - elements [1][0...] dice. 6,10,10
    // [2] - elements [2][0...] math '',+2+sin(,)+
    // [3] - elements [3][0...] dice letter. d,d,d
    // [4] - elements [4][0...] dice type. 0,0,0
    lold_sliced=M0Math(xSL[0],xSL[1],xSL[2],[['e','y'],['f','g'],['p','b']],'6',['d','t']);

    tSL=lold_sliced[0];
    ttSL=lold_sliced[1];
    aSL=lold_sliced[2];
    var t;
    var c=0;
    var res='';
    for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
     if((t<aSL.length)&&(aSL[t])) res+=aSL[t];
     if((t<tSL.length)&&(tSL[t]!=''))
       res+=tSL[t];
    }
    if(res.length>0)
      if(res[0]=='+') res=res.substring(1);
    xSL=parse_slice_dice(res,9,[['d','t'],['e','y'],['f','g'],['p','b']]);

    var sub_res=[];
    var c=0;
    var tmp;
    for(var t=0;t<xSL[0].length;t++)
		if(xSL[0][t]!='') {
			tmp=xSL[0][t].match(/\d*(?=[a-z])/i);
			if(tmp=='') tmp=1;
			sub_res.push(tmp+'d'+xSL[1][c++]);
		}
  if(res.indexOf('Syntax error')==0)
    return ldice+'= '+res;
  else
	 return sub_res.join('|')+'_'+ldice;
}
function SS_post(ldice,rnd_arr) {
  if(rnd_arr==null) return [];
  // for Forbiden lands system
  // e- egensakper, f- ferdigheter, p-pryl
  // y - Yellow dice, g - green dice, b - black dice.
  // ldice
  //    4y+3g+b, string of dice
  // rnd_arr
  //    array of random values to be used, the results of roling the dice
  // Returns array of strings
  //    First is expression: ex 3y+d+1
  //    second is math and dice results: ex (1+3+6)+3+1 = 5
  //    Third is critical info, for mutant list of ones roled for e,y,p and b dice. ex y=-1
  // Cleans input of commented text and add 1 to fx d6 so it is 1d6
  var lclean_dice=parse_add_one(parse_RemoveComment(ldice.replace(/\s/g, '')),11);
// 11 system m0, d and t inclued for normal dice.
  var xSL=parse_slice_dice(lclean_dice,11,[['d','t'],['e','y'],['f','g'],['p','b']]);
// returns mutidimentional array
  // [0] - elements [0][0...] Dice as string. 1d6+2+sin(1d10)+2d10 f.eks blir 1d6,1d10,2d10
  // [1] - elements [1][0...] dice. 6,10,10
  // [2] - elements [2][0...] math '',+2+sin(,)+
  // [3] - elements [3][0...] dice letter. d,d,d
  // [4] - elements [4][0...] dice type. 0,0,0
  lold_sliced=SSMath(xSL[0],xSL[1],xSL[2],[['e','y'],['f','g'],['p','b'],['d','t']],['6','8','10','12'],[]);

  tSL=lold_sliced[0];
  ttSL=lold_sliced[1];
  aSL=lold_sliced[2];
  var t;
  var c=0;
  var res='';
  for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
    if((t<aSL.length)&&(aSL[t])) res+=aSL[t];
    if((t<tSL.length)&&(tSL[t]!=''))
      res+=tSL[t];
  }
  if(res.length>0)
    if(res[0]=='+') res=res.substring(1);
  const ldice_regex = /(["'])(?:(?=(\\?))\2.)*?\1/i;
  ldice=ldice.match(ldice_regex);
  if(ldice==null) ldice='';
  if(Array.isArray(ldice)) ldice=ldice[0]
  ldice+=res;
  var prev_bruten={};
  const regex_bruten = /(?<="press.+ \().+(?=\):")/gi;
  var bruten=ldice.match(regex_bruten);
  var letters_used=['d','e','f','p'];
  var one_cnt=     [ 0,  0 , 0,  0];
  const alle_dice=[['d','t'],['e','y'],['f','g'],['p','b']]
  if(bruten!=null) {
    const regex_br_splitt = /[^,]+/gi;
    var bruten=bruten[0].match(regex_br_splitt);
    for(var el of bruten) {
      const regex_letter=/[a-z]/gi;
      const regex_number=/-\d+/gi;
      var letter=el.match(regex_letter);
      var num=el.match(regex_number);
      prev_bruten[letter]=num;
      for(var t=0;t<alle_dice.length;t++)
        if(alle_dice[t].includes(letter[0]))
          one_cnt[t]=num;
    }
  }
  var lclean_dice=parse_add_one(parse_RemoveComment(ldice),11);
  // 11 system SS,.
  var xSL=parse_slice_dice(lclean_dice,11,alle_dice);
  // returns mutidimentional array
    // [0] - elements [0][0...] Dice as string. 1d6+2+sin(1d10)+2d10 f.eks blir 1d6,1d10,2d10
    // [1] - elements [1][0...] dice. 6,10,10
    // [2] - elements [2][0...] math +2+sin(,)+
    // [3] - elements [3][0...] dice letter. d,d,d
    // [4] - elements [4][0...] dice type. 0,0,0
  var res='';
  var res2='';
  var res3='';
  var r=0;
  var cnt;
  var sub_res=[];
  for(var t=0;t<xSL[4].length;t++)
    letters_used[xSL[4][t]]=xSL[3][t];
  for(var t=0;(t<xSL[0].length)||(t<xSL[2].length);t++) {
    if(t<xSL[2].length) {
      res+=xSL[2][t];
      res2+=xSL[2][t];
    }
    if(t<xSL[0].length) {
      sub_res=[];
      cnt=Number(xSL[0][t].match(/\d*(?=[a-z])/i));
      for(var tt=0;tt<cnt;tt++)
        if(r<rnd_arr.length) {
          if(rnd_arr[r]==1)
            one_cnt[xSL[4][t]]--;
          sub_res.push(rnd_arr[r++]);  
        }
      if(sub_res.length>0)
        if(sub_res.length>1) {
          res+='('+sub_res.sort().join('+')+')';
          for(var tt=0;tt<sub_res.length;tt++)
            if(parseInt(sub_res[tt])>5) sub_res[tt]=(Math.round((parseInt(sub_res[tt])-5)/2)).toString(); else sub_res[tt]='0';
          res2+='('+sub_res.sort().join('+')+')';
        } else {
          res+=sub_res[0];
        if(parseInt(xSL[1][t])>12) res2+=sub_res[0];
          else if(parseInt(sub_res[0])>5) res2+=(Math.round((parseInt(sub_res[0])-5)/2)).toString(); else res2+='0';
        }

    }
  }
  if(one_cnt[1]<0) res3+=letters_used[1]+'='+one_cnt[1];
    if(one_cnt[3]<0) {
      if(res3!='') res3+=', ';
      res3+=letters_used[3]+'='+one_cnt[3];
    }
  if(res3!='') res3='"'+res3+'"';
    return [res,res2,res3];
}
  function Mutant0_post(ldice,rnd_arr) {
// e- egensakper, f- ferdigheter, p-pryl
// y - Yellow dice, g - green dice, b - black dice.
// ldice
//    4y+3g+b, string of dice
// rnd_arr
//    array of random values to be used, the results of roling the dice
// Returns array of strings
//    First is expression: ex 3y+d+1
//    second is math and dice results: ex (1+3+6)+3+1 = 5
//    Third is critical info, for mutant list of ones roled for e,y,p and b dice. ex y=-1
// Cleans input of commented text and add 1 to fx d6 so it is 1d6
  var lclean_dice=parse_add_one(parse_RemoveComment(ldice.replace(/\s/g, '')),9);
// 9 system m0, d and t inclued for normal dice.
  var xSL=parse_slice_dice(lclean_dice,9,[['d','t'],['e','y'],['f','g'],['p','b']]);
// returns mutidimentional array
  // [0] - elements [0][0...] Dice as string. 1d6+2+sin(1d10)+2d10 f.eks blir 1d6,1d10,2d10
  // [1] - elements [1][0...] dice. 6,10,10
  // [2] - elements [2][0...] math '',+2+sin(,)+
  // [3] - elements [3][0...] dice letter. d,d,d
  // [4] - elements [4][0...] dice type. 0,0,0
  lold_sliced=M0Math(xSL[0],xSL[1],xSL[2],[['e','y'],['f','g'],['p','b']],'6',['d','t']);

  tSL=lold_sliced[0];
  ttSL=lold_sliced[1];
  aSL=lold_sliced[2];
  var t;
  var c=0;
  var res='';
  for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
   if((t<aSL.length)&&(aSL[t])) res+=aSL[t];
   if((t<tSL.length)&&(tSL[t]!=''))
     res+=tSL[t];
  }
  if(res.length>0)
    if(res[0]=='+') res=res.substring(1);
  const ldice_regex = /(["'])(?:(?=(\\?))\2.)*?\1/i;
  ldice=ldice.match(ldice_regex);
  if(ldice==null) ldice='';
  if(Array.isArray(ldice)) ldice=ldice[0]
  ldice+=res;
  var prev_bruten={};
	const regex_bruten = /(?<="press.+ \().+(?=\):")/gi;
	var bruten=ldice.match(regex_bruten);
	var letters_used=['d','e','f','p'];
	var one_cnt=     [ 0,  0 , 0,  0];
	const alle_dice=[['d','t'],['e','y'],['f','g'],['p','b']]
	if(bruten!=null) {
		const regex_br_splitt = /[^,]+/gi;
		var bruten=bruten[0].match(regex_br_splitt);
		for(var el of bruten) {
			const regex_letter=/[a-z]/gi;
			const regex_number=/-\d+/gi;
			var letter=el.match(regex_letter);
			var num=el.match(regex_number);
		    prev_bruten[letter]=num;
		    for(var t=0;t<alle_dice.length;t++) {
		       if(alle_dice[t].includes(letter[0])) {
				      one_cnt[t]=num;
			     }
			  }
		}
	}
	var lclean_dice=parse_add_one(parse_RemoveComment(ldice),9);
	// 9 system m0, d and t inclued for normal dice.
    var xSL=parse_slice_dice(lclean_dice,9,alle_dice);
	// returns mutidimentional array
    // [0] - elements [0][0...] Dice as string. 1d6+2+sin(1d10)+2d10 f.eks blir 1d6,1d10,2d10
    // [1] - elements [1][0...] dice. 6,10,10
    // [2] - elements [2][0...] math +2+sin(,)+
    // [3] - elements [3][0...] dice letter. d,d,d
    // [4] - elements [4][0...] dice type. 0,0,0
    var res='';
    var res2='';
    var res3='';
    var r=0;
    var cnt;
    var sub_res=[];
    for(var t=0;t<xSL[4].length;t++)
        letters_used[xSL[4][t]]=xSL[3][t];
    for(var t=0;(t<xSL[0].length)||(t<xSL[2].length);t++) {
		if(t<xSL[2].length) {
		   res+=xSL[2][t];
		   res2+=xSL[2][t];
		}
		if(t<xSL[0].length) {
			sub_res=[];
			cnt=Number(xSL[0][t].match(/\d*(?=[a-z])/i));
			for(var tt=0;tt<cnt;tt++)
				if(r<rnd_arr.length) {
					if(rnd_arr[r]==1) {
						one_cnt[xSL[4][t]]--;
					}
					sub_res.push(rnd_arr[r++]);

				}
			if(sub_res.length>0)
				if(sub_res.length>1) {
					res+='('+sub_res.sort().join('+')+')';
					if(xSL[4][t]==0) {
						res2+='('+sub_res.sort().join('+')+')';
					} else {
						for(var tt=0;tt<sub_res.length;tt++)
							if(sub_res[tt]=='6') sub_res[tt]='1'; else sub_res[tt]='0';
						res2+='('+sub_res.sort().join('+')+')';
					}
				} else {
					res+=sub_res[0];
					if(xSL[4][t]==0) res2+=sub_res[0];
					else if(sub_res[0]!='6') res2+='0'; else res2+='1';
				}

		}
    }
    if(one_cnt[1]<0) res3+=letters_used[1]+'='+one_cnt[1];
    if(one_cnt[3]<0) {
	   if(res3!='') res3+=', ';
	   res3+=letters_used[3]+'='+one_cnt[3];
	}
	if(res3!='') res3='"'+res3+'"';
    return [res,res2,res3];
}
function Labyrinth_pre(ldice) {
    // l- lowest, h- high, t or d normal dice
    // ldice
    //    4l+3h+d, string of dice
    // Cleans input of commented text and spaces and add 1 to fx d6 so it is 1d6
    var lclean_dice=parse_add_one(parse_RemoveComment(ldice.replace(/\s/g, '')),10);
    
    // 10 system labyrinth, d and t inclued for normal dice.
    var xSL=parse_slice_dice(lclean_dice,10,[['d','t'],['h'],['l']]);
    // returns mutidimentional array
      // [0] - elements [0][0...] Dice as string. 1d6+2+sin(1d10)+2d10 f.eks blir 1d6,1d10,2d10
      // [1] - elements [1][0...] dice. 6,10,10
      // [2] - elements [2][0...] math '',+2+sin(,)+
      // [3] - elements [3][0...] dice letter. d,d,d
      // [4] - elements [4][0...] dice type. 0,0,0
    
    var sub_res=[];
    var c=0;
    var tmp;
    for(var t=0;t<xSL[0].length;t++)
    if(xSL[0][t]!='') {
      tmp=xSL[0][t].match(/\d*(?=[a-z])/i);
      if(tmp=='') tmp=1;
      sub_res.push(tmp+'d'+xSL[1][c++]);
    }
    return sub_res.join('|')+'_'+ldice;
  }
  function Labyrinth_post(ldice,rnd_arr) {
  // h- high, l- low, d/t-normal dice
  // ldice
  //    4h+3d+3, string of dice
  // rnd_arr
  //    array of random values to be used, the results of roling the dice
  // Returns array of strings
  //    First is expression: ex h+3d+3
  //    second is math and dice results: ex (6)+(3+4+6)+3 = 22
  // Cleans input of commented text and add 1 to fx d6 so it is 1d6
    var lclean_dice=parse_add_one(parse_RemoveComment(ldice.replace(/\s/g, '')),10);
  // 10 system labyrinth, d and t inclued for normal dice.
    var xSL=parse_slice_dice(lclean_dice,10,[['d','t'],['h'],['l']]);
  // returns mutidimentional array
    // [0] - elements [0][0...] Dice as string. 1d6+2+sin(1d10)+2d10 f.eks blir 1d6,1d10,2d10
    // [1] - elements [1][0...] dice. 6,10,10
    // [2] - elements [2][0...] math '',+2+sin(,)+
    // [3] - elements [3][0...] dice letter. d,d,d
    // [4] - elements [4][0...] dice type. 0,0,0
  
    tSL=xSL[0];
    ttSL=xSL[1];
    aSL=xSL[2];
    var t;
    var c=0;
    var res='';
    var res2='';
    var cnt;
    var r=0;
    for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
      if((t<aSL.length)&&(aSL[t])) { 
        res+=aSL[t];
        res2+=aSL[t];
      }
      if((t<tSL.length)&&(tSL[t]!=''))
        cnt=Number(xSL[0][t].match(/\d*(?=[a-z])/i));
        sub_res=[];
        for(var k=0;k<cnt;k++)
          if(rnd_arr) if(r<rnd_arr.length) sub_res.push(rnd_arr[r++]);
        if(sub_res.length>1) {
          res+='('+sub_res.sort().join('+')+')';
          if(xSL[4][t]==0) res2+='('+sub_res.sort().join('+')+')';
          if(xSL[4][t]==1) res2+=sub_res.sort()[sub_res.length-1];
          if(xSL[4][t]==2) res2+=sub_res.sort()[0];
        } else {
          res+=sub_res[0];
          res2+=sub_res[0];
        }
    }
    return [res,res2,''];
  }
  function parse_rawinput(value) {
  //console.log('parse_rawinput - value:'+value);
//9#09/03/2021 22"2:43,029 -  2d6_2y=4 = 5 #6:6,6"|2d6:6,1 # GM007
//9#10/03/2021 00:07:08,154 -  5t100+2t4=(65+48+71+39+53)+(4+1) = 281 #100:65,100:48,100:71,100:39,100:53,4:4,4"|5d100:65,48,71,39,53,2d4:4,1 # GM007
  //var bakvalue=value;
  var result=value;
  var res;
  var resarr=[];
  var lines=value.match(/[^\r\n]+/g);
  if (lines.length==0) lines=[value];
  for (const value of lines) {
	  var SplitHash=value.split('#');
	  var sys=Number(SplitHash[0]);
	  if((sys==9)/*m0*/||(sys==10)/*labyrinth*/||(sys==11)/*ss*/) {
		  if(SplitHash.length>3) {
  			var dice_tmp=SplitHash[SplitHash.length-2];
  			dice_tmp=dice_tmp.split('|');
  			dice_tmp=dice_tmp[0];
  			var rnd_arr=dice_tmp.match(/(?!\d+:)\d+/ig);
  			var input_tmp=SplitHash[SplitHash.length-3];
  			const regex = /(?<=_).+(?==4 = 5)/ig;
  			const str=input_tmp;
  			var input=str.match(regex);
  			if(input) {
  				input=input[0];
  				if(input!='') {
  				  if(sys==9) var m0_post=Mutant0_post(input,rnd_arr);
            if(sys==10) var m0_post=Labyrinth_post(input,rnd_arr);
  				  if(sys==11) var m0_post=SS_post(input,rnd_arr);
  				   var r1=value.split('-');
  				   try {
  					  var me=math.evaluate(m0_post[1]);
  				   }
  				   catch(err){
  					   var me='Syntax Error: '+err.message;
  				   }
  				   res=r1[0]+'-  '+input+'='+m0_post[0]+' = '+me+' '+m0_post[2]+'#'+SplitHash[SplitHash.length-2]+'#'+SplitHash[SplitHash.length-1];
             resarr.push(res);
  				}
  			} else {
          var r1=value.split('-');
          const regex_error =/(?<=( - )).+(?==4 = 5)/;
          const regex_user =/(?<=( # )).+$/;
          var err_msg=str.match(regex_error);
          var err_usr=value.match(regex_user);
          err_msg=err_msg[0];
          err_usr=err_usr[0];
          res=r1[0]+'-  '+err_msg+'#'+'# '+err_usr;
          resarr.push(res);
        }
  		}
    } else resarr.push(value);
  }
  if(resarr.length) result=resarr.join('\n');

  return result;
}
function parse_Get_Dice_Letter2(text,darr,def) {
// 1d6 or 1t6, get t or d
// darr - array of dice letters
// def - default letter
   var res=def;
   if(text) {
			res=text.match(new RegExp('('+darr.join('|')+')', 'gi'));
			if(!res) res=def;
      if(Array.isArray(res)) res=res[0];
   }
   return res;
}
function parse_Get_Dice_Number2(text,darr) {
// gets the number of dice to role
// darr - array of dice letters
   var res='0';
   if(text) {
      res=text.match(new RegExp('\\d+(?=['+darr.join('')+'])'), 'gi');
			if(!res) res='0';
      if(Array.isArray(res)) res=res[0];
   }
   return res;
}
function oneDiceSSMath(tSL,ttSL,aSL,darr,dtype,incconst) {
  // dice math for loop-system, like 3t6-1t6+3-1 is 2t6+2
  // Input
  //    tSL  Dice strings. 1d6+2+sin(1d10)+2d10 turns into 1d6,2d10
  //    ttSL The dice used. 6,10,10
  //    aSL  math '',+2,+sin(1d10)
  // darr -  array of types of dice letters
  //        example: ['e','y']
  //    dtype max dice value. d6 is 6. array
  //    incconst - include constants
  // Output
  //    Returns the inputs with the results of the math.
  //    Array of error messages, 0 dice_math error 1 none dice_math error
  var error=['',''];
  var AllTdefaultType=true;
//  for(const element of ttSL)
//    if(!dtype.includes(element)) AllTdefaultType=false;
  if(AllTdefaultType) {
    var dice_tmp='';
    var math_tmp='';
    var dice_letter=darr[0];
    var tmp='';
    var t;
    var NrT='';
    for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
      if(t<aSL.length) tmp=aSL[t]; else tmp='';
      NrT='';
      if(t<tSL.length)
        if(tSL[t]!='') {
          if(ttSL[t]==dtype) {
            NrT=parse_Get_Dice_Number2(tSL[t],darr);
            dice_letter=parse_Get_Dice_Letter2(tSL[t],darr,dice_letter);
          } else { NrT='0'; }
        }
      dice_tmp+=tmp.replace(/\d/g,'0')+NrT.toString();
      math_tmp+=tmp+NrT.toString().replace(/\d/g,'0');
    }
    try {
      var dice_tmp=math.evaluate(dice_tmp);
    }
    catch(err){
      error[0]='Syntax error: '+err.message;
      var dice_tmp=0;
    }
    try {
      var math_tmp=math.evaluate(math_tmp);
    }
    catch(err){
      error[1]='Syntax error: '+err.message;
      var math_tmp=0;
    }

//	  dice_tmp=eval(dice_tmp);
//	  math_tmp=eval(math_tmp);
    if(!incconst) math_tmp=0;
    if(math_tmp>=0) var math_tmp_str='+'+math_tmp;
    if(math_tmp<0) var math_tmp_str=''+math_tmp;
    if(math_tmp==0)  var math_tmp_str='';
    if(dice_tmp==0) {
        tSL=[];
        aSL=[math_tmp_str];
        ttSL=[];
      } else if(dice_tmp<0) {
        dice_tmp=-dice_tmp;
        tSL=[dice_tmp+dice_letter+dtype];
        if(math_tmp==0) aSL=['-']; else aSL=['-',math_tmp_str];
        ttSL=[dtype];
      } else {
        if(math_tmp>=0) math_tmp='+'+math_tmp;
        tSL=[dice_tmp+dice_letter+dtype];
        if(math_tmp==0) aSL=['+']; else aSL=['+',math_tmp_str];
        ttSL=[dtype];
      }
    }
    return [tSL,ttSL,aSL,error];
}
function oneDiceMath(tSL,ttSL,aSL,darr,dtype,incconst) {
// dice math for loop-system, like 3t6-1t6+3-1 is 2t6+2
// Input
//    tSL  Dice strings. 1d6+2+sin(1d10)+2d10 turns into 1d6,2d10
//    ttSL The dice used. 6,10,10
//    aSL  math '',+2,+sin(1d10)
// darr -  array of types of dice letters
//        example: ['e','y']
//    dtype max dice value. d6 is 6.
//    incconst - include constants
// Output
//    Returns the inputs with the results of the math.
//    Array of error messages, 0 dice_math error 1 none dice_math error
  var error=['',''];
   var AllTdefaultType=true;
   for(const element of ttSL)
	   if(element!=dtype) AllTdefaultType=false;
   if(AllTdefaultType) {
      var dice_tmp='';
      var math_tmp='';
      var dice_letter=darr[0];
      var tmp='';
      var t;
      var NrT='';
      for(t=0;(t<tSL.length)||(t<aSL.length);t++) {
          if(t<aSL.length) tmp=aSL[t]; else tmp='';
          NrT='';
          if(t<tSL.length)
            if(tSL[t]!='') {
              NrT=parse_Get_Dice_Number2(tSL[t],darr);
              dice_letter=parse_Get_Dice_Letter2(tSL[t],darr,dice_letter);
            }
		  dice_tmp+=tmp.replace(/\d/g,'0')+NrT.toString();
		  math_tmp+=tmp+NrT.toString().replace(/\d/g,'0');
	  }
    try {
     var dice_tmp=math.evaluate(dice_tmp);
    }
    catch(err){
      error[0]='Syntax error: '+err.message;
      var dice_tmp=0;
    }
    try {
     var math_tmp=math.evaluate(math_tmp);
    }
    catch(err){
      error[1]='Syntax error: '+err.message;
      var math_tmp=0;
    }

//	  dice_tmp=eval(dice_tmp);
//	  math_tmp=eval(math_tmp);
    if(!incconst) math_tmp=0;
    if(math_tmp>=0) var math_tmp_str='+'+math_tmp;
    if(math_tmp<0) var math_tmp_str=''+math_tmp;
    if(math_tmp==0)  var math_tmp_str='';
	  if(dice_tmp==0) {
        tSL=[];
        aSL=[math_tmp_str];
        ttSL=[];
      } else if(dice_tmp<0) {
        dice_tmp=-dice_tmp;
        tSL=[dice_tmp+dice_letter+dtype];
        if(math_tmp==0) aSL=['-']; else aSL=['-',math_tmp_str];
        ttSL=[dtype];
      } else {
        if(math_tmp>=0) math_tmp='+'+math_tmp;
        tSL=[dice_tmp+dice_letter+dtype];
        if(math_tmp==0) aSL=['+']; else aSL=['+',math_tmp_str];
        ttSL=[dtype];
      }
   }
   return [tSL,ttSL,aSL,error];
}
function SSMath(tSL,ttSL,aSL,darr,def,darr2) {
  // dice math for Forgoten Lands-system, like 3p6-1p6+3-1+t8+2t8 is 2p6+3t8+2
  // Input
  //    tSL  Dice strings. 1d6+2+sin(1d10)+2d10 turns into 1d6,2d10
  //    ttSL The dice used. 6,10,10
  //    aSL  math '',+2,+sin(1d10)
  //    def - array of system dice, d6 is 6
  //        example: ['6','8','10','12']
  // darr - double array of types of dice letters
  //        example: [['e','y'],['f','g'],['p','b'],['t','d']]
  //                 this is 4 type of dice, with each type dice two
  //                 diffrent possible letter alternativs.
  //        there can be one charater or more in any group, and one or more groupes.
  //        [['d']] one dice type fx 3d6.
  // darr2 - array of dice letters to not do math on
  
  // Output
  //    Returns the inputs with the results of the math.
    var AllTdefaultType=true;
    for(const element of ttSL)
      if(!def.includes(element)) AllTdefaultType=false;
//    console.log(AllTdefaultType);
    if(AllTdefaultType) {
      var lsliced=[];
      for(var k=0;k<def.length;k++)
        for(var t=0;t<darr.length;t++) {
          ls=oneDiceSSMath(tSL,ttSL,aSL,darr[t],def[k],(t==(darr.length-1))&&(k==(def.length-1)));
          if((ls[3][0]!='')||(ls[3][1]!=''))
            if(ls[3][0]!='')
              lsliced.push([[],[],[ls[3][0]]]);
            else
              lsliced.push([[],[],[ls[3][1]]]);
          else
            if(((t==(darr.length-1))&&(k==(def.length-1)))||(ls[0].length>0)) lsliced.push(ls);
        }
      tSL2=[];
      ttSL2=[];
      aSL2=[];
      for(var t=0;t<tSL.length;t++) {
        if(darr2.includes(parse_Get_Dice_Letter2(tSL[t],darr2,'').toLowerCase())) {
          tSL2.push(tSL[t]);
          ttSL2.push(ttSL[t]);
          num=aSL[t].toString().replace(/.+\d/g,'');
          if((t==0)&&(tSL[t]!='')&&(num=='')) num='+';
          aSL2.push(num);
        }
      }
      tSL=tSL2;
      ttSL=ttSL2;
      aSL=aSL2;
      for(var ls of lsliced) {
        for(var t of ls[0]) tSL.push(t);
        for(var tt of ls[1]) ttSL.push(tt);
        for(var a of ls[2]) aSL.push(a);
      }
    }
    if((tSL.length==0)&&(ttSL.length==0)&&(aSL.length>0)) {
      var SyntaxError=false;
      for(var a of aSL) if(a.indexOf('Syntax error')==0) SyntaxError=true;
      if(SyntaxError) aSL=uniqueSortNoCase(aSL);
    }
    return [tSL,ttSL,aSL];
  }
  function M0Math(tSL,ttSL,aSL,darr,def,darr2) {
// dice math for loop-system, like 3t6-1t6+3-1 is 2t6+2
// Input
//    tSL  Dice strings. 1d6+2+sin(1d10)+2d10 turns into 1d6,2d10
//    ttSL The dice used. 6,10,10
//    aSL  math '',+2,+sin(1d10)
//    def - default dice, d6 is 6
// darr - double array of types of dice letters
//        example: [['e','y'],['f','g'],['p','b']]
//                 this is 3 type of dice, with each type dice two
//                 diffrent possible letter alternativs.
//        there can be one charater or more in any group, and one or more groupes.
//        [['d']] one dice type fx 3d6.
// darr2 - array of dice letters to not do math on

// Output
//    Returns the inputs with the results of the math.
  var AllTdefaultType=true;
  for(const element of ttSL)
	  if(element!=def) AllTdefaultType=false;
  if(AllTdefaultType) {
    var lsliced=[];
    for(var t=0;t<darr.length;t++) {
      ls=oneDiceMath(tSL,ttSL,aSL,darr[t],def,t==(darr.length-1));
      if((ls[3][0]!='')||(ls[3][1]!=''))
        if(ls[3][0]!='')
          lsliced.push([[],[],[ls[3][0]]]);
        else
          lsliced.push([[],[],[ls[3][1]]]);
      else
        if((t==(darr.length-1))||(ls[0].length>0)) lsliced.push(ls);
    }
    tSL2=[];
    ttSL2=[];
    aSL2=[];
    for(var t=0;t<tSL.length;t++) {
      if(darr2.includes(parse_Get_Dice_Letter2(tSL[t],darr2,'').toLowerCase())) {
        tSL2.push(tSL[t]);
        ttSL2.push(ttSL[t]);
        num=aSL[t].toString().replace(/.+\d/g,'');
        if((t==0)&&(tSL[t]!='')&&(num=='')) num='+';
        aSL2.push(num);
      }
    }
    tSL=tSL2;
    ttSL=ttSL2;
    aSL=aSL2;
    for(var ls of lsliced) {
      for(var t of ls[0]) tSL.push(t);
      for(var tt of ls[1]) ttSL.push(tt);
      for(var a of ls[2]) aSL.push(a);
    }
  }
  if((tSL.length==0)&&(ttSL.length==0)&&(aSL.length>0)) {
    var SyntaxError=false;
    for(var a of aSL) if(a.indexOf('Syntax error')==0) SyntaxError=true;
    if(SyntaxError) aSL=uniqueSortNoCase(aSL);
  }
  return [tSL,ttSL,aSL];
}
