var TokenArray=new Array();
var TokenArrayName=new Array();
var subHTML="";
var subSCRIPT="";
var subCSS="";
function SearchArray(lArray,lSearch) {
// Find lSearch (string) text in lArray (array) case insensetive, return index or -1.
// Match must be complete, every letter. If not found, -1 is returned.
    var idx=-1;
    var aLen=lArray.length;
    if((aLen!=undefined)&&(aLen>0)) {
       var llSearch=lSearch.toLowerCase();
       var Loop=true;
       var t=0;
       while(Loop) {
             if(t<aLen) {
                if(lArray[t].toLowerCase()==llSearch) {
                   idx=t;
                   Loop=false;
                } else { t++; }
             } else { Loop=false; }
       }
    }
    return idx;
}
function GetTokenStorage(sys) {
// Populate global TokenArray (array) and TokenArrayName (array) for
// sys (integer)
// 	0 - Generelt
// 	1 - D6
// 	2 - GURPS
// 	3 - Mutant
// 	4 - TL
// 	5 - B5
// 	6 - WoD
// 	7 - WoDv2
// From cookies.
//   'mdvc_ts_token_used_'+sys  is 'OK' if new token system is used
//   'mdvc_ts_token_'+sys tokens
    var token_status=localStorage.getItem('mdvc_ts_token_used_'+sys);       // Get cookie, 'OK' if new storage system is used. For backward compatability
    var raw_token=localStorage.getItem('mdvc_ts_token_'+sys);               // Get all the tokes from cookies
    if((token_status=='OK')&&(raw_token!=undefined)) {                      // Check if these are not legacy cookies, empty cookies are handled as legacy
        TokenArray.length=0;                                                // Emties global array of token values
        TokenArrayName.length=0;                                            // Emties global array of token names
        var lTokenName;                                                     // Temporary storage for one token name.
        var lTokenValue;                                                    // Temp storage for token values.
        var lines = raw_token.split('\\n');                                 // array lines = lines in the token cookie
        var maxlen=lines.length;                                            // Number of lines in token cookie
        var l;                                                              // tmp integer for local for-loops
        for(l=0;l<maxlen;l++) {                                             // Iterate the lines in the token cookie.
            lTokenName=GetToken(lines[l]);                                  // Get token name from current cookie line.
            if(lTokenName!='') {                                            // Token name must have value
					   if(SearchArray(TokenArrayName,lTokenName)==-1) {             // Check that name is unique, not stored in global name array.
                  TokenArray.push(lines[l]);                                // Fill global array with tokens and there values.
               }
            }
        }
        var t=0;                                                            // temp integer of index in global token array
        while(t<TokenArray.length) {                                        // Removes tokens if value=name, or it's empty from global array.
              if(((TokenArrayName[t]+':')==TokenArray[t])||(TokenArray[t]=='')) {
                   delete TokenArray[t];
              }
              t++;
        }
        TokenArray=uniqueSortNoCase(TokenArray);                            // Sort global array alphabeticaly, deleting duplicates.
        for(t=0;t<TokenArray.length;t++) {                                  // Fill global TokenArrayName with the tokens names.
            TokenArrayName.push(GetToken(TokenArray[t]));                   // Get token name.
        }
        if(TokenArray[0]==undefined) {                                      // If global tokenarray has noe valid elements, empty global token and name arrays.
           TokenArrayName.length=0;
           TokenArray.length=0;
        }
        var x=document.getElementById("token");                             // Get handle of web-page token pulldown.
        x.options.length=0;                                                 // Empty token pulldown.
        for(t=0;t<TokenArrayName.length;t++) {													// Fill pulldown token menu with tokennames.
            x.options[x.options.length]=new Option(TokenArrayName[t],TokenArrayName[t]);
        }
        var sTokenArray=new Array();                                        // Temporary storage for supertokens.
        var pulldowns="";
        var tmpstr1;
        var tmpstr2;
        var sTokenName;                                                     // Temporary string for super token name
        var sTokenValue;
        var inHTML=false;                                                    // Temporary string for super token value
        var tmpHTML;
        var select=0;
        for(t=0;t<TokenArray.length;t++) {													  // Go trough global TokenArrays and make html pulldown bokses for supertokens if found.
            sTokenArray=isSuperToken(TokenArray[t]);                        // If it's a supertoken, it returns it
            if(sTokenArray.length>1) {                                      // Super token found, add pulldown to web page
               sTokenName=GetToken(sTokenArray[0]);                         // Supertoken name.
               sTokenValue=GetTokenEnd(sTokenArray[0]);                     // Selected value for the supertoken, selected sub token.
               var n='token_'+sTokenName;
               if((subHTML!=undefined)&&(subHTML!=null)) {
                    var tmp=subHTML.match(new RegExp("<select.*?(name=(\"|\')*"+n+"(\"|\')*.*id=(\"|\')*"+n+"(\"|\')*.*|id=(\"|\')*"+n+"(\"|\')*.*name=(\"|\')*"+n+"(\"|\')*.*)>(.|\n|\r)*<\/select>", "gmi"));
               } else { tmp=null; }
               inHTML=((tmp!=undefined)&&(tmp!=null));                       // HTML for supertoken pulldown.
               if(inHTML) {
                 tmpHTML="";
                 var x=document.getElementById(n);
                 x.options.length=0;
                 var ltmpTokenArrayName;
               } else {
                 pulldowns+="<table style=\"float:left;margin-right:10px\"><TR><TD><DIV ID=\"token2_"+sTokenName+"\" NAME=\"token2_"+sTokenName+"\">"+TokenArrayName[t]+": </DIV></TD><TD><select name=\"token_"+sTokenName+"\" id=\"token_"+sTokenName+"\" onchange=SuperTokenChange(\""+sTokenName+"\") onkeypress=isEnterSToken(event,\""+sTokenName+"\")>\n";
               }
               for(l=1;l<sTokenArray.length;l++) {                          // Fill pulldown with supertokes sub values.
                   tmpstr1=GetToken(sTokenArray[l]);										// Sub token name
//                    tmpstr2=GetTokenEnd(sTokenArray[l]);                     // Sub token value WARNING may be needed
                   if(tmpstr1=="") { tmpstr1=sTokenArray[l]; }              // Sub token is not a name value pair
                   if(tmpstr1==sTokenValue) {                               // This is the selected sub token.
                      if(inHTML) {
                         select=l-1;
                         x.options[x.options.length]=new Option(tmpstr1,tmpstr1);
                      } else {
                         pulldowns+="<option value=\""+tmpstr1+"\" selected>"+tmpstr1+"</option>\n";
                      }
                   } else {                                                 // This is not the selected sub token.
                      if(inHTML) {
                         x.options[x.options.length]=new Option(tmpstr1,tmpstr1);
                      } else {
                         pulldowns+="<option value=\""+tmpstr1+"\">"+tmpstr1+"</option>\n";
                      }
                   }
                   if(inHTML) { Set(n,select); }
               }
               pulldowns+="</select></TD></TR></TABLE>\n";
            } else {
               var n='token_'+TokenArrayName[t];
               if((subHTML!=undefined)&&(subHTML!=null)) {
                   var tmp=subHTML.match(new RegExp("<input.*?(name=(\"|\')*"+n+"(\"|\')*.*id=(\"|\')*"+n+"(\"|\')*.*|id=(\"|\')*"+n+"(\"|\')*.*name=(\"|\')*"+n+"(\"|\')*.*).*?>", "gmi"));
               } else { tmp=null; }
               inHTML=((tmp!=undefined)&&(tmp!=null));
               if(inHTML) {
                  Set(n,GetTokenEnd(TokenArray[t]));
               }
            }
        }
		                                                                       // Add supertoken pulldown to html page.
        document.getElementById('SToken').innerHTML=pulldowns+"<table style=\"clear: left;\"><TR><TD></TD></TR></TABLE>\n";
        sTokenArray=[];                                                     // Garbage colleciton.
    } else {																									     // Legacy tokens or not initalized
        FillTokenList_old(sys);																	     // Popolate global token arrays, legacy metod
        SetTokenStorage(sys);																	       	// Stores token for game system in cookies.
    }
}
function GetSubHTMLStorage(sys) {
//
    subHTML=localStorage.getItem('mdvc_ts_html_'+sys);                      // get global subhtml from cookie
    document.getElementById("SubHTML").innerHTML=subHTML;
    document.getElementById("userScript").innerHTML='';
    document.getElementById('userScript').remove();                         // Old script tag must be removed and a new empty one added to make the browser reread the injected JS    s = document.createElement('script');
    s = document.createElement('script');
    s.type = 'text/javascript';
    s.id="userScript"
    document.body.appendChild(s);
    subSCRIPT=localStorage.getItem('mdvc_ts_script_'+sys);
    document.getElementById("userScript").innerHTML=subSCRIPT;
    subCSS=localStorage.getItem('mdvc_ts_css_'+sys);
    document.getElementById("UserStyle").innerHTML=subCSS;
}
function SuperTokenChange(Value) {
// Event generated when supertoken pulldown menus are changed on the web page.
// Value is name of supertoken pulldown on the web page.
// The selected token in the supertoken name "Value" is changed in the global token arrays.
    var TokenPos=Les("token");                                              // Index selected in the token pulldown on the webpage (not a supertoken pulldown).
    var x=document.getElementById("token_"+Value);                          // "token_"+value is the name of the token pulldown on the page.
    var Select_Value=x.options[x.selectedIndex].value;                      // Select_Value is the string selected now in the value supertoken pulldown.
    var TokenIdx=SearchArray(TokenArrayName,Value);                         // Index of this supertoken in the gobal array TokenArrayName.
    var sTokenArray=isSuperToken(TokenArray[TokenIdx]);                     // array containng all information about this supertoken.
    var NewToken="";
    NewToken=GetToken(sTokenArray[0])+':'+Select_Value;                     // New selected value in supertoken "name of token"+':'+"Value of token".
    var t;
    for(t=1;t<sTokenArray.length;t++) {                                     // Make the rest of the supertoken, above.
        NewToken+='{'+sTokenArray[t]+'}';
    }
    ModToken(Les("system"),NewToken);                                       // Change the global token to the new value in the supertoken.
    Set("token",TokenPos);                                                  // Cleanup generat token pulldown, so that it does not change.
    document.getElementById("token_"+Value).focus();                        // Set focus to the changed supertoken.
}
function ModToken(sys,token,refresh) {
// Change, add or modify token. Global arrays TokenArray and TokenArrayName.
// sys (integer)
// 	0 - Generelt
// 	1 - D6
// 	2 - GURPS
// 	3 - Mutant
// 	4 - TL
// 	5 - B5
// 	6 - WoD
// 	7 - WoDv2
// token (string)
//   name of token':'value of token
// refresh (boolean)
//   om false refresher ikke localstorage (cookies) web-form, om den er undefined eller true, gjÃ¸r det.
// if token is satt to name of token':'  the token will be deleted.
// returns boolean
//   false indicates falure, true sucsess.
    if(refresh==undefined) var refresh=true;							    // If you call function with 2 parameters, refresh.
    var Res=false;                                                          // Result of function, defaults to falure.
    if(DelToken(sys,token,refresh)) {                                       // If token value is empty, delete token, and exit with true.
       Res=true;
    } else {                                                                // We are not deleteing try to add or modify.
       if(AddToken(sys,token,refresh)) {                                    // Modify or add new token.
          Res=true;
       }
    }
    return Res;                                                             // Boolean true if sucsessfull.
}
Array.prototype.remove = function(from, to) {
// Array Remove - By John Resig (MIT Licensed)
    var rest = this.slice((to || from) + 1 || this.length);
    this.length = from < 0 ? this.length + from : from;
    return this.push.apply(this, rest);
};
function DelToken(sys,token,refresh) {
// Delete, token. Global arrays TokenArray and TokenArrayName.
// sys (integer)
// 	0 - Generelt
// 	1 - D6
// 	2 - GURPS
// 	3 - Mutant
// 	4 - TL
// 	5 - B5
// 	6 - WoD
// 	7 - WoDv2
// token (string)
//   name of token':'
// refresh (boolean)
//  om false refresher ikke localstorage (cookies) web-form, om den er undefined eller true, gjÃ¸r det.
// if token is satt to name of token':'  the token will be deleted.
// returns boolean
//   false indicates falure, true sucsess.
    if(refresh==undefined) var refresh=true;							    // If you call function with 2 parameters, refresh.
    var lTokenName=GetToken(token).toLowerCase();                           // Get part of token before ':'
    var Res=false;                                                          // Defaults to failed.
    var ltoken=token.toLowerCase();
    if(ltoken==(lTokenName+':')) {                                          // Is this a proper formated token for deletion, token name':'
       var delPos=SearchArray(TokenArrayName,lTokenName);                   // Get index of token that is to be deleted in global array.
       if(delPos>-1) {                                                      // Does this token actualy exist?
          var DelStr=TokenArrayName[delPos].toLowerCase();
          if(DelStr.indexOf(lTokenName)==0) {                               // Confirm that token starts at the beginning of string, that they are actualy equal.
             Res=true;                                                      // Token can be deleted, return true.
             TokenArray.remove(delPos);                                     // Delete token from global array
             TokenArrayName.remove(delPos);
             if(refresh) {                                                  // If you enables web refresh and web-form refresh.
                SetTokenStorage(sys);                                      	// Stores token for game system in cookies.
                GetTokenStorage(sys);                                       // Populate global TokenArray (array) and TokenArrayName (array).
                FillSuggestList('dummy');                                   // ????
             }
          }
       }
    }
    return Res;                                                             // Returns true if deletion is sucessful.
}
function GetTokenIdx(TokenName) {
// Returns index of TokenName in global token arrays, -1 if it is unknown.
    return SearchArray(TokenArrayName,TokenName);
}
function AddToken(sys,token,refresh) {
// Add token to cookie for sys and global arrays
// token (string)
//   Name of token':'value of token
// sys (integer)
// 	0 - Generelt
// 	1 - D6
// 	2 - GURPS
// 	3 - Mutant
// 	4 - TL
// 	5 - B5
// 	6 - WoD
// 	7 - WoDv2
// refresh (boolean)
//  om false refresher ikke localstorage (cookies) web-form, om den er undefined eller true, gjÃ¸r det.
// returns boolean
//   false indicates falure, true sucsess.
    var lTokenName=GetToken(token);                                         // Substring before ':'.
    var lTokenValue=GetTokenEnd(token);                                     // Substring after ':'.
    var Res=false;                                                          // Result defaults to fail, that is false.
    if(refresh==undefined) var refresh=true;							    // If you call function with 2 parameters, refresh.
                                                                            // Check that the token is corectly formated.
    if(token.toLowerCase()==(lTokenName.toLowerCase()+':'+lTokenValue.toLowerCase())) {
        var l=token_split_sub(lTokenName);
        var r=token_split_sub(lTokenValue);
        if((l.length>1)&&(l.length==r.length)) {
            for(var c=0;c<l.length;c++)
                token_add_or_mod(l[c],r[c]);
        } else {
            token_add_or_mod(lTokenName,lTokenValue);
        }        

        if(refresh) {                                                        // If you enables web refresh and web-form refresh.
	      SetTokenStorage(sys);                                             // Stores token for game system in cookies.
          GetTokenStorage(sys);                                             // Populate global TokenArray (array) and TokenArrayName (array).
       }
       Res=true;                                                            // Token was sucessfully added.
       if(refresh) FillSuggestList('dummy');
    }
    return Res;                                                             // Returns boolean true if sucsess.
}
function token_add_or_mod(l,r) {
    var TokenIdx=GetTokenIdx(l);                                            // Get index of token in the global token array.
    if(TokenIdx==-1) {                                                      // New token.
       TokenArray.push(l+':'+r);                                              // Add token to global array.
       TokenArrayName.push(l); 
    } else {                                                                // Token exists alredy.
       TokenArray[TokenIdx]=l+':'+r;                                              // Alter existiing token, new value.
    } 
}
function token_split_sub(t) {
    const regex = /[a-z|øæåöä\d_]+/gmi;
    return t.match(regex);
}
function SetTokenStorage(sys) {
// Store Tokens to cookies.
// sys (integer)
// 	0 - Generelt
// 	1 - D6
// 	2 - GURPS
// 	3 - Mutant
// 	4 - TL
// 	5 - B5
// 	6 - WoD
// 	7 - WoDv2
    localStorage.setItem('mdvc_ts_token_used_'+sys,'OK');                   // This is not a legacy token, it can conatin supertokesn.
    localStorage.setItem('mdvc_ts_token_'+sys,TokenArray.join('\\n'));      // Global tokenarray, all tokens, stored in cookie.
}
function SetSubHTMLStorage(sys) {
// Store subHTML to cookies.
// sys (integer)
// 	0 - Generelt
// 	1 - D6
// 	2 - GURPS
// 	3 - Mutant
// 	4 - TL
// 	5 - B5
// 	6 - WoD
// 	7 - WoDv2
    localStorage.setItem('mdvc_ts_html_'+sys,subHTML);                      // Global subHTML to cookie
    localStorage.setItem('mdvc_ts_script_'+sys,subSCRIPT);
    localStorage.setItem('mdvc_ts_css_'+sys,subCSS);
}
function GetToken(par) {
// Get token name part in token, if this is an valid token.
//  name:value, return name (string)
// token name can include ':' if name is encapsulated in qoutes.
    if(par!=undefined) {                                                    // Sanitycheck, if input string is undefinded return ''.
       var TmpVal='';                                                       // Temp string for token.
       var TokenFound=false;                                                // True if token found.
                                                                            // A token must contain ':', and not start with write or url.
       if(((par.indexOf(':'))>-1)&&(par.indexOf('write ')!=0)&&(par.indexOf('url ')!=0)) {
            var InQoutes=false;                                             // Are we inside quotes in par-variable
            var t=0;                                                        // integer to count throug charaters in par variable.
            var TmpChr;                                                     // tmporary char for single char from par varaibale.
            var Looping=true;                                               // true if we are iterating par variable
            do {                                                            // char for char scan of par varable.
                TmpChr=par[t];                                              // get one char from par variable
                if((InQoutes==false)) {                                     // Not inside quotes
                                                                            // Quotes detected, set inQuotes true, and TmpChr to ''.
                    if((TmpChr=='\'')||(TmpChr=='\"')) { InQoutes=true; TmpChr='';
                    } else {                                                // Quotes not detected
                        if(TmpChr!=':') { TmpVal+=TmpChr; }                 // Not ':' name-value-sepeator, add char to potential token
                        else {                                              // ':' name-value-sepeator, name part found.
                            Looping=false;                                  // Stop loop
                            TokenFound=true;                                // Token name found.
                        }
                    }
                }
                                                                            // Check if quotes ends
                if((InQoutes)&&((TmpChr=='\'')||(TmpChr=='\"'))) { InQoutes=false; }
                t++;                                                        // Next character in par string
                if(t>=par.length) { Looping=false; }                        // End of string, no token.
            } while(Looping);
       }
       if(TokenFound==false) { TmpVal=''; }                                 // No token name found, return empty string.
       return TmpVal;                                                       // Return token.
    } else return '';
}
function GetTokenEnd(par) {
// Return token value.
// Checks if there is a token in par (string), and returns it's value
// or "" if none found.
// name:value
    var TmpVal='';                                                          //
    var TokenFound=false;                                                   // Token value found
    if((par!=undefined)&&(par!=null))
        if((par.indexOf(':'))>-1) {                                             // A valid token must contain ':'
            var InQoutes=false;                                                 // Are we inside quites in the string.
            var t=0;                                                            // Posistion in string.
            var TmpChr;                                                         // Charater at position in string.
            var Looping=true;                                                   // Continue to loop throug string.
            do {                                                                // Loop throug string looking for a token value.
                TmpChr=par[t];
                if((InQoutes==false)) {
                                                                                // Quotes detected, set inQuotes true, and TmpChr to ''.
                    if((TmpChr=='\'')||(TmpChr=='\"')) { InQoutes=true; TmpChr='';
                    } else {                                                    // Quotes not detected
                        if(TmpChr==':') {                                       // :-sepeator, value part found.
                        Looping=false;                                       // Stop loop
                        TokenFound=true;                                     // TOken value found.
                        }
                    }
                }
                                                                                // Check if quotes ends
                if((InQoutes)&&((TmpChr=='\'')||(TmpChr=='\"'))) { InQoutes=false; }
                t++;                                                            // Next character in par string
                if(t>=par.length) { Looping=false; }                            // End of string, no token.
            } while(Looping);
            if(t<par.length) { TmpVal=par.slice(t); }
        }
    if(TokenFound==false) { TmpVal=''; }                                    // No token value found, return empty string.
    return TmpVal;
}
function SplittTokenData(par) {
// For old token system
    var ParSplit=SplittTokenName(par);                                      //
    var InParentisis=false;
    var RetArray=new Array;
    var LenParSplit=ParSplit.length;
    var t;
    var TmpVal;
    var TmpChr;
    var TmpChrLast;
    var Parentisis='';
    var lastpos=0;
    var minpos;
    var pluspos;
    for(t=0;t<LenParSplit;t++){
        TmpVal=ParSplit[t];
        TmpChr=TmpVal[0];
        if(InParentisis==false){
            if(TmpChr=='(') { InParentisis=true;
            } else {
                RetArray.push(TmpVal);
            }
        }
        if(InParentisis) {
            TmpChrLast=TmpVal[TmpVal.length-1];
            if(TmpChr=='(') { TmpVal=TmpVal.slice(1,TmpVal.length); }
            if(TmpChrLast==')') {
                TmpVal=TmpVal.slice(0,TmpVal.length-1);
                InParentisis=false;
                RetArray.push(Parentisis+TmpVal);
                Parentisis='';
            } else {
                minpos=par.indexOf('-',lastpos);
                pluspos=par.indexOf('+',lastpos);
                if((minpos<pluspos)&&(minpos!=-1)){lastpos=minpos;}else{lastpos=pluspos;}
                if(lastpos==-1){
                    Parentisis+=TmpVal;
                    lastpos=0;
                } else {
                    Parentisis+=TmpVal+par[lastpos];
                }
            }
        }
    }
    return RetArray;
}
function SplittTokenName(par){
// For old token system
       var TmpArray1=new Array;
       var TmpArray2=new Array;
       var TmpArray3=new Array;
       var TmpStr;
       TmpArray1=par.split('+');
       var t;
       var l;
       for(t=0;t<TmpArray1.length;t++){
           TmpStr=TmpArray1[t];
           TmpArray2=TmpStr.split('-');
           for(l=0;l<TmpArray2.length;l++){
               TmpArray3.push(TmpArray2[l]);
           }
       }
       return TmpArray3;
}
function uniqueSortNoCase(arr) {
// Sorts array ignoring case and deleting duplicates.
    return uniqueSort(arr, function (a, b) {  return a.toLowerCase().localeCompare(b.toLowerCase())});
}
function uniqueSort(arr, sortby) {
// Used by uniqueSortNoCase, above.
    var A1= arr.slice();
    A1= typeof sortby== 'function'? A1.sort(sortby): A1.sort();
    var last= A1.shift(), next, A2= [last];
    while(A1.length){
        next= A1.shift();
        while(next=== last) next= A1.shift();
        if(next!=undefined){
            A2[A2.length]= next;
            last= next;
        }
    }
    return A2;
}
function FillTokenList(sys) {
// Populate global TokenArray (array) and TokenArrayName (array) for
// sys (integer)
// 	0 - Generelt
// 	1 - D6
// 	2 - GURPS
// 	3 - Mutant
// 	4 - TL
// 	5 - B5
// 	6 - WoD
// 	7 - WoDv2
// From cookies.
//   'mdvc_ts_token_used_'+sys  is 'OK' if new token system is used
//   'mdvc_ts_token_'+sys tokens
    GetSubHTMLStorage(sys);
    GetTokenStorage(sys);
}
function FillTokenList_old(sys) {
// For old legacy cookie storage, no longer used, populates global arrays from cookies.
      var x=document.getElementById("token");
      x.options.length=0;               // TÃÂ¸mmer 1.4 action, sÃÂ¥n at nye ting kan settes inni boxen.
      var lLogCount;
      lLogCount=GetLogCount('terning');
      var t;
      var l;
      var maxlen;
      var tmpstr;
      var tmpstr2;
      var TmpArrayVar=new Array;
      var TmpArrayVal=new Array;
      var lsys;
      TokenArray.length=0;
      TokenArrayName.length=0;
      for(t=lLogCount;t>=0;t--){
          lsys=GetLogSys('terning',t);
          if(lsys==sys){
              tmpstr=GetLog('terning',t).toLowerCase();
              if((tmpstr!='')&&(tmpstr!=null)){
                  TmpArrayVal=SplittTokenName(RemoveQouted(GetToken(tmpstr)));
                  TmpArrayVar=SplittTokenData(RemoveQouted(GetTokenEnd(tmpstr)));
                  tmpstr2=GetToken(tmpstr).toLowerCase();
                  if((tmpstr2!='')&&(tmpstr2!=undefined)) {
                      if(TmpArrayVal.length>TmpArrayVar.length) {maxlen=TmpArrayVal.length;}else{maxlen=TmpArrayVar.length;}
                      for(l=0;l<maxlen;l++){
                          if(TokenArrayName.indexOf(TmpArrayVal[l].toLowercase())==-1){
                            TokenArrayName.push(TmpArrayVal[l].toLowerCase());
                            TokenArray.push(TmpArrayVal[l].toLowerCase()+':'+TmpArrayVar[l].toLowerCase());
                          }
                      }
                  }
              }
          }
      }
      t=0;
      while(t<TokenArray.length){
          if((TokenArrayName[t]+':')==TokenArray[t]){
                delete TokenArrayName[t];
                delete TokenArray[t];
          }
          t++;
      }
      TokenArrayName=uniqueSortNoCase(TokenArrayName);
      TokenArray=uniqueSortNoCase(TokenArray);
	   var ltmpTokenArrayName;
      for(t=0;t<TokenArrayName.length;t++) {
			if(ltmpTokenArrayName!=undefined) {
				ltmpTokenArrayName=TokenArrayName[t].toLowerCase();
				x.options[x.options.length]=new Option(ltmpTokenArrayName,ltmpTokenArrayName);  // Legger til single action i 1.4
			}
      }
}
function tokenchange() {
// Not used.
}
function isSuperToken(lsToken) {
// Splits supertoken into array
// If lsToken (string) is a supertoken it is splitt into elemets,
//   first item is token-name and it's value, the next are supertoken sub-tokens.
// If lsToken is a normal token, an array containing one entry will be returned with
//   the normal token value sett.
    var laToken="";
    if(lsToken!=undefined) {
       var tmpLsToken=lsToken.replace(new RegExp("}", 'g'),"");
       laToken=tmpLsToken.split("{");
    }
    return laToken;
  //{Default:1T6}{Verdi_definert_i_token_liste}{VerdieNr3:2t6}
}
function processSuperToken(tValue) {
// Processes token and supertokens, returning their values
// tValue (string) token to decode
// returns tokens decoded value
    var sTokenList=isSuperToken(tValue);                                    // Splits supertoken into array
    var result=tValue;                                                      // Not a supertoken;
    var TmpStr1;
    var TmpStr2;
    var orgTokenArrayLen=TokenArray.length;                                 // Number of tokens in global array.
    if(sTokenList.length>1) {                                               // Is super token
       result=sTokenList[0];                                                // Value of supertoken, contains name':'value
       var t;
       for(t=1;t<sTokenList.length;t++) {                                   // Itterate sub-tokens.
           TmpStr1=GetToken(sTokenList[t]);                                 // Name of subtoken.
           TmpStr2=GetTokenEnd(sTokenList[t]);                              // Value of subtoken.
		                                                                       // Super token sub token er ikke alerede definert.
           if((SearchArray(TokenArrayName,TmpStr1)==-1)&&(TmpStr1!="")&&(TmpStr2!="")) {
               TokenArrayName.push(TmpStr1);                                // Add token to global arrays.
               TokenArray.push(TmpStr1+':'+TmpStr2);
           }
       }
    }
    if(result!=tValue) {                                                    // Is Supertoken.
       var lDToken=GetToken(result);                                        // Supertoken name.
       if(lDToken=='') {                                                    // Supertoken has a name.
          var TokenIdx=SearchArray(TokenArrayName,result);                  // Get Supertoken index i global token array.
          if(TokenIdx>-1) {                                                 // Supertoken is in global array.
             if(TokenArrayName[TokenIdx]==result) {                         // Token is only name of token
                result=TokenArray[TokenIdx];                                // Get compleate token.
             } else { result=RecurseTokens(result); }                       // ????
          } else { result=RecurseTokens(result); }
       } else { result=RecurseTokens(result); }
       ResetProcessSuperToken(orgTokenArrayLen);                            // ????
    }
    var tmpToken=GetTokenEnd(result);                                       // Get token value.
    if(tmpToken!='') { result=tmpToken; }                                   // If value is empty, return token.
    return result;
}
function ResetProcessSuperToken(NewValues) {
// Delets the last #NewValues (integer) from global Token arrays.
//  Used to delete temporary added sub tokens form supertokens to the global arrays.
    var tmpTokenCnt=TokenArrayName.length-NewValues;                        // Get number of new subtoken values, to delete.
    var t;                                                                  // conuter interger.
    if(tmpTokenCnt>0) {                                                     // There are subtokens in globalarrays to delete.
       for(t=0;t<tmpTokenCnt;t++) {                                         // Number of tokens to delete.
           TokenArrayName.remove(TokenArrayName.length-1);                  // Delete last token from global array.
           TokenArray.remove(TokenArray.length-1);
       }
    }
}
function RecurseTokens(lToken) {
// Deals with nested tokens and super tokens.
// If a token points to another token, its value is another token.
// Or it is a supertoken, this will decode to token to its final value.
// lToken (string), the token or supertoken to be decoded.
// returns (string), the decoded token.
    var isSplitt=true;                                                      //
    var lD=GetTokenEnd(lToken);                                             // Value part of lToken
    var t;
    var tmptoken;
    var TmpStr1;
    var TmpStr2;
    var tokenIdx;
    var tmpTokenCnt=TokenArray.length;                                      // Length of global token array.
    lD=processSuperToken(lD);                                               // Processes token and supertokens, returning their values
    if((lD=='')||(lD==undefined)||(lD==null)) {                             // Failed to process supertokes
        lD=lToken;
        isSplitt=false;
    }
    var strtsearch=0;                                                       // Posistion in parsed token to search from.
    var OKhit=false;                                                        // If strsearch hits the position of one of the global tokens.
    var maxtokens;
    var repeattokens=10;                                                    // Maximum times a token can refere to another, to avoid infinite loops.
    var lastToken="";
    var llD;
    while((repeattokens>0)&&(lastToken.toLowerCase()!=lD.toLowerCase())) {  // Token must have changed for last time, to continue to try du decode it
           lastToken=lD;                                                    // Store current value to check if it has changed
           repeattokens--;                                                  // Maximum times a token can refere to another, to avoid infinite loops.
           for(t=0;t<TokenArrayName.length;t++) {                           // Go thrugh globale stored tokens.
               tmptoken=TokenArrayName[t];                                  // Get current global token.
               maxtokens=100;
               llD=lD.toLowerCase();                                        // Lowercase decoded token, so far.
               if(tmptoken!=undefined) {                                    // Current global token must exist.
                                                                            // Can current global token be found in token being parsed, from strtsearch posistion
                  while((strtsearch=llD.indexOf(tmptoken.toLowerCase(),strtsearch))>-1) {
                         OKhit=false;
                                                                            // WARNING: posible bug, in checking that token found is not suronded by character, specially after! FIX
                         if(strtsearch==0) { OKhit=true; }                  // Global token is at the beginning of the token beegin search (token found)
                                                                            // Checks that caracter before found global token is not alphnomeric ore qoute.
                         else if((alphanumeric(lD[strtsearch-1])==false)&&(lD[strtsearch-1]!='"')&&(lD[strtsearch-1]!="\'")) { OKhit=true; }
                         if(OKhit==true) {                                  // Global token located.
                            if((strtsearch+tmptoken.length)<lD.length) {    // Are we at the end of the search token.
                                                                            // Check that character after token is leagal, WARNING check wether this works FIX.
                                if((alphanumeric(lD[strtsearch+tmptoken.length])==true)||(lD[strtsearch+tmptoken.length]=='?')||(lD[strtsearch+tmptoken.length]=='&')||(lD[strtsearch+tmptoken.length]=='_')||(lD[strtsearch+tmptoken.length]=='"')||(lD[strtsearch+tmptoken.length]=="\'")) {OKhit=false;}
                            }
                         }
						          if((OKhit)&&(strtsearch>-1)) {                     // Global token found in scanned string.
                             TmpStr1=GetToken(TokenArray[t]);               // Global token name.
                                                                            // Global token value paresed for value.
                             TmpStr2=processSuperToken(GetTokenEnd(TokenArray[t]));
                             if(Null_Token(TmpStr2)==false) {               // The value of teh global token is not nil or null.
                                                                            // Translates decodet value to "old value" (decoded value)
                                lD=lD.slice(0,strtsearch)+'\"'+TmpStr1+'\"('+TmpStr2+')'+lD.slice(strtsearch+tmptoken.length)
                             } else {                                       // Global token has value of nil or Null.
                                                                            // Is charater before found token + or -.
                                if((lD[strtsearch-1]=='+')||(lD[strtsearch-1]=='-')) {
                                                                            // Null or nill tokens are deleted so + or - is altso deleted.
                                    lD=lD.slice(0,strtsearch-1)+lD.slice(strtsearch+tmptoken.length);
                                                                            // Null or nill tokens are delete som + or - is deleted, after, WARNING check if +Null+ works FIX
                                } else if((lD[strtsearch+tmptoken.length]=='+')||(lD[strtsearch+tmptoken.length]=='-')) {
                                           lD=lD.slice(0,strtsearch)+lD.slice(strtsearch+tmptoken.length+1);
                                       } else {
                                           lD=lD.slice(0,strtsearch)+'0'+lD.slice(strtsearch+tmptoken.length);
                                       }
                             }
                                                                            // Jump to after found global token.
                             strtsearch=strtsearch+2+TmpStr1.length+TmpStr2.length;
                         }
                                                                            // If we've parsed this position 100times, og noting found, skip it.
                         if(((maxtokens--)<0)||(OKhit==false)) { strtsearch+=tmptoken.length+1; }
                  }
               }
           }
    }
    if(isSplitt) { lD=GetToken(lToken)+':'+lD; }                            // If it a token or a supertoken. name:token value
    ResetProcessSuperToken(tmpTokenCnt);                                    // Clean global token arrays from added sub-tokens.
    return lD;
}
function RunTokens() {
// Processes token on the web-page
    var lD=Les('terning');                                                  // Dice or text to run, from web-page
    var lsys=Les('system');                                                 // sys (integer) from web page, 0 - Generelt, 1 - D6, 2 - GURPS, 3 - Mutant, 4 - TL, 5 - B5, 6 - WoD, 7 - WoDv2
    var TmpArray=new Array;
    AddLog('terning',lD.toLowerCase(),lsys);                                // ????
    var TokenClear=DelToken(lsys,lD);                                       // Delete, token. Global arrays TokenArray and TokenArrayName. Returns true if sucsessfull
    var lDToken=GetToken(lD);                                               // Get token name part in token, if this is an valid token. '' if its not a token.
    if(lDToken!='') {                                                       // It is a token.
        if(TokenClear==false){ AddToken(lsys,lD); }                         // Having proven it is a new token definition, add it to global arrays.
    } else {                                                                // What ever it is, it is not a token defenition
        var TokenIdx=SearchArray(TokenArrayName,lD);                        // Look for it in the global token array.
        if(TokenIdx>-1) {                                                   // Found in global token array, it is a stored token.
           if(TokenArrayName[TokenIdx].toLowerCase()==lD.toLowerCase()) {   // Probably unesensry extra check for that this is a hit in the global token array.
              SettDice(RecurseTokens(TokenArray[TokenIdx]));                // Deals with nested tokens and super tokens. And having translatd setts it as new dice tekst.
           }
        } else {                                                            // Not a token found in global array, and not a token defenition. Probably?
            var strtsearch=0;                                               // Posistion in parsed token to search from.
            var OKhit=false;                                                // If strsearch hits the position of one of the global tokens.
            var maxtokens;
            var tmptoken;
            var TmpStr1;
            var TmpStr2;
            var t;
            for(t=0;t<TokenArrayName.length;t++) {                          // Go thrugh globale stored tokens.
                tmptoken=TokenArrayName[t];                                 // Get current global token.
                maxtokens=100;
                                                                            // Can current global token be found in token being parsed, from strtsearch posistion
                while((strtsearch=lD.toLowerCase().indexOf(tmptoken.toLowerCase(),strtsearch))>-1) {
                    OKhit=false;
                                                                            // WARNING: posible bug, in checking that token found is not suronded by character, specially after! FIX
                    if(strtsearch==0) { OKhit=true; }                       // Global token is at the beginning of the token beegin search (token found)
                                                                            // Checks that caracter before found global token is not alphnomeric ore qoute.
                    else if(alphanumeric(lD[strtsearch-1])==false) { OKhit=true; }
                    if(OKhit==true) {                                       // Global token located.
                        if((strtsearch+tmptoken.length)<lD.length) {        // Are we at the end of the search token.
                                                                            // Check that character after token is leagal, WARNING check wether this works FIX.
                            if(alphanumeric(lD[strtsearch+tmptoken.length])==true) {OKhit=false;}
                        }
                    }
                    if((OKhit)&&(strtsearch>-1)) {                          // Global token found in scanned string.
                        TmpStr1=GetToken(TokenArray[t]);                    // Global token name.
                        TmpStr2=GetTokenEnd(TokenArray[t]);                 // Global token value, WARNING must it be parced? paresed using processSuperToken
                                                                            // WARNING: shoud we check if token is null token here?
                                                                            // Translates decodet value to "old value" (decoded value)
                        lD=lD.slice(0,strtsearch)+'\"'+TmpStr1+'\"('+TmpStr2+')'+lD.slice(strtsearch+tmptoken.length)
                                                                            // Jump to after found global token.
                        strtsearch=strtsearch+2+TmpStr1.length+TmpStr2.length;
                    }
                    if((maxtokens--)<0) { strtsearch=lD.length+1; }         // If we've parsed this position 100times, skip it.
                }
            }
            SettDice(lD);                                                   // Sett dice text to parsed dice.
        }
    }
    LogPos=-1;                                                              // ????
    if(TokenClear==false) {                                                 // Token could not be deleted from global array, is not in global array
        resetlastcommand();                                                 // ????
//        if(((lsys==11)||(lsys==10)||(lsys==9)||(lsys==8))&&(TokenIdx>-1)) {
 //           SettDice(lDToken);
//            RunTokens();
//        } else {
            RPrull();
//        }
        if(Les('system')==5) { SettTarget(''); }                            // Special for system B5
    }
    SettDice('');                                                           // Clear dice text on web-page
}
function RunToken(token,sys) {
    var lsys=Les('system');                                                 // sys (integer) from web page, 0 - Generelt, 1 - D6, 2 - GURPS, 3 - Mutant, 4 - TL, 5 - B5, 6 - WoD, 7 - WoDv2
    var lD=Les('terning');                                                  // Dice or text to run, from web-page
    Set('system',sys);
    SettDice(token);
    EnterDice();
    SettDice(lD);
    Set('system',lsys);
}
function ModHTMLtoken(token) {
    var lsys=Les('system');                                                 // sys (integer) from web page, 0 - Generelt, 1 - D6, 2 - GURPS, 3 - Mutant, 4 - TL, 5 - B5, 6 - WoD, 7 - WoDv2
    var lvalue=Les('token_'+token);                                                 // sys (integer) from web page, 0 - Generelt, 1 - D6, 2 - GURPS, 3 - Mutant, 4 - TL, 5 - B5, 6 - WoD, 7 - WoDv2
    var lD=Les('terning');                                                  // Dice or text to run, from web-page
    if(MyTrim(lvalue)=="") { lvalue="Null"; }
    ModToken(lsys,token+':'+lvalue);
    SettDice(lD);
}
function isDelToken(e) {
// Deletes a token in main-token pull-down, if DEL-key is pressed.
// will also show help if CTRL-F1 is pressed.
    var keynum;                                                             // Charaters pressed at byte
    if(window.event) { keynum = e.keyCode; }                                // Magic to get the character pressed in the web-page
    else if(e.which) { keynum = e.which; }
    if((e.keyIdentifier=='F1')&&(isCtrl == true)) { ShowHelp('token'); }    // Hey, CTLR-F1 means help neded.
    if (keynum==46) {                                                       // del-key pressed
        var lD=Les('terning');                                              // Read text input from web-page.
        var tokenIdx=Les("token");                                          // Read main token-pulldown index form web-page.
        var tmptoken=GetToken(TokenArray[tokenIdx]);                        // Get name token from global array.
        SettDice(tmptoken.toLowerCase()+':');                               // Sett dice text to name':', delete token.
        RunTokens();                                                        // Run and role token, that is delete it.
        SettDice(lD);                                                       // Reset the dice text back to what it was.
                                                                            // Sett focus back to the main token pulldown, in 0.1sec.
        tfocus_terning=setTimeout(function() { document.getElementById('token').focus(); },100);
    }
    // del:46
}
function isEnterSToken(e,Value) {
// Prosseses key events (e) pressed in supertoken pull-down (Value) on the webpage.
    if(LesEnableInput("token_"+Value)==true) {                                // Only prossed if the supertoken is enabled in the web page
       var x=document.getElementById("token_"+Value);                         // Get the index of selected supertoken.
       var Select_Value=x.options[x.selectedIndex].value;
       var TokenIdx=SearchArray(TokenArrayName,Value);                        // Get det array index of supertoken in global token array
       var sTokenArray=isSuperToken(TokenArray[TokenIdx]);                    // Splits supertoken into array
       var NewToken=sTokenArray[0];                                           // Get name and setting of supertoken.
       var tmptoken=GetToken(NewToken);                                       // Name of supertoken.
       if(window.event) { keynum = e.keyCode; }                               // Magic to get the character pressed in the web-page
       else if(e.which) { keynum = e.which; }
       var lD=Les('terning');                                                 // Read dice text so we can resetet later.
       if(keynum==61) {                                                       // '=' pressed
          SettDice(TokenArray[TokenIdx]);                                     // Put token name in dice text.
                                                                              // Sett focus back to the (value) supertoken pulldown, in 0.1sec.
          tfocus_terning=setTimeout(function() { document.getElementById("token_"+Value).focus(); },100);
       } else if(keynum==42) {                                                // '*' pressed
                 if(lD!='') { tmptoken=lD+'*'+tmptoken; }                     // If dice text is not empty append '*'token-name. If it is empty just sett it to tokenname.
                 if(tmptoken!=undefined) { SettDice(tmptoken); }
                                                                              // Sett focus back to the (value) supertoken pulldown, in 0.1sec.
                 tfocus_terning=setTimeout(function() { document.getElementById("token_"+Value).focus(); },100);
              } else if(keynum==47) {                                         // divide-key is pressed
                        if(lD!='') { tmptoken=lD+'/'+tmptoken; }              // If dice text is not empty append '/'token-name. If it is empty just sett it to tokenname.
                        if(tmptoken!=undefined) { SettDice(tmptoken); }
                                                                              // Sett focus back to the (value) supertoken pulldown, in 0.1sec.
                        tfocus_terning=setTimeout(function() { document.getElementById("token_"+Value).focus(); },100);
		                } else if(keynum==43) {                                  // plus-key is pressed
		                          if(lD!='') { tmptoken=lD+'+'+tmptoken; }       // If dice text is not empty append '+'token-name. If it is empty just sett it to tokenname.
		                          if(tmptoken!=undefined) { SettDice(tmptoken); }
                                                                              // Sett focus back to the (value) supertoken pulldown, in 0.1sec.
		                          tfocus_terning=setTimeout(function() { document.getElementById("token_"+Value).focus(); },100);
		                       } else if(keynum==45) {                           // minus-key is pressed
                                      tmptoken=lD+'-'+tmptoken;               // If dice text is not empty append '-'token-name. If it is empty just sett it to tokenname.
                                      if(tmptoken!=undefined) { SettDice(tmptoken); }
                                                                              // Sett focus back to the (value) supertoken pulldown, in 0.1sec.
                                         tfocus_terning=setTimeout(function() { document.getElementById("token_"+Value).focus(); },100);
                                   } else if(keynum==13) {                    // enter-key is pressed
                                             if(lD=='') {                     // If the dice-text is empty, prosess supertoken
                                                if(tmptoken!=undefined) { SettDice(tmptoken); }
                                             }
                                             LogPos=-1;                       // ?????
                                             resetlastcommand();              // ?????
                                            // RunTokens();
                                             mousecut(33);
                                                                              // Sett focus back to the (value) supertoken pulldown, in 0.1sec.
                                             tfocus_terning=setTimeout(function() { document.getElementById("token_"+Value).focus(); },100);
                                          }
    }
    return false;
}
function isEnterToken(e) {
// Prosseses key events (e) pressed in token pull-down on the webpage.
// Se isEnterSToken for comments
    if(LesEnableInput("terning")==true) {                                     //
        var keynum
        if(window.event) { keynum=e.keyCode; }
        else if(e.which) { keynum=e.which; }
         // -:45    +:43    =:61    /:47    *:42
        var lD=Les('terning');
        var tokenIdx=Les("token");
        var tmptoken=GetToken(TokenArray[tokenIdx]);
        if(keynum==61) {   // er lik
           if((tokenIdx<TokenArray.length)&&(tokenIdx>-1)&&(tokenIdx!=null)) {
               if(tmptoken!=undefined) { SettDice(TokenArray[tokenIdx]); }
           }
           tfocus_terning=setTimeout(function() { document.getElementById('token').focus(); },100);
        } else if(keynum==42) {   // gange
                  if((tokenIdx<TokenArray.length)&&(tokenIdx>-1)&&(tokenIdx!=null)) {
                      if(lD!='') { tmptoken=lD+'*'+tmptoken; }
                      if(tmptoken!=undefined) { SettDice(tmptoken); }
                      tfocus_terning=setTimeout(function() { document.getElementById('token').focus(); },100);
                  }
               } else if(keynum==47) {   // dele
                         if((tokenIdx<TokenArray.length)&&(tokenIdx>-1)&&(tokenIdx!=null)) {
                             if(lD!='') { tmptoken=lD+'/'+tmptoken; }
                             if(tmptoken!=undefined) { SettDice(tmptoken); }
                             tfocus_terning=setTimeout(function() { document.getElementById('token').focus(); },100);
                         }
                      } else if(keynum==43) {   // plus
                                if((tokenIdx<TokenArray.length)&&(tokenIdx>-1)&&(tokenIdx!=null)) {
                                    if(lD!='') { tmptoken=lD+'+'+tmptoken; }
                                    if(tmptoken!=undefined) { SettDice(tmptoken); }
                                    tfocus_terning=setTimeout(function() { document.getElementById('token').focus(); },100);
                                }
                             } else if(keynum==45) {   // minus
                                       if((tokenIdx<TokenArray.length)&&(tokenIdx>-1)&&(tokenIdx!=null)) {
                                           tmptoken=lD+'-'+tmptoken;
                                           if(tmptoken!=undefined) { SettDice(tmptoken); }
                                           tfocus_terning=setTimeout(function() { document.getElementById('token').focus(); },100);
                                       }
                                    } else if(keynum==13) {    // enter
                                              if(lD=='') {
                                                 if((tokenIdx<TokenArray.length)&&(tokenIdx>-1)&&(tokenIdx!=null)) {
                                                     if(tmptoken!=undefined) { SettDice(tmptoken); }
                                                 }
                                              }
                                              LogPos=-1;
                                              resetlastcommand();
                                              //RunTokens();
                                              mousecut(33);
                                              tfocus_terning=setTimeout(function() { document.getElementById('token').focus(); },100);
                                           }
    }
    return false;
}
function Save_Token_Edit(text,filetype,add) {
// Save button on token editbox for the web page.
// Populates the global token arrays with contents and stores them in cookies.
    var lz=['.ztxt', '.zjs','.zcss','.ztoken','.zhtml'];
    if(lz.includes(filetype)) {
        text=LZString.decompressFromUTF16(text);
        filetype=filetype.replace('.z','.');
    }
    if(text==undefined) var tmp_area_all=Les('token_edit_area'); else var tmp_area_all=text;                                     // Token textbox from webpage
    if(filetype==undefined) filetype='.txt';
    if(add==undefined) add=false;
    filetype=filetype.toLowerCase();
    if(filetype=='.txt') {
      var tmp_script=tmp_area_all.match(new RegExp("<script.*>((.|\n|\r)*?)<\/script>", "i"));     
      var tmp=tmp_area_all.replace(new RegExp("<script.*>((.|\n|\r)*?)<\/script>", "gmi"),"");
      var tmp_css=tmp_area_all.match(new RegExp("<css.*>((.|\n|\r)*?)<\/css>", "i"));
      var tmp=tmp.replace(new RegExp("<css.*>((.|\n|\r)*?)<\/css>", "gmi"),"");
      var tmp_html=tmp.match(new RegExp("<html.*>((.|\n|\r)*?)<\/html>", "i"));
      var tmp_area=tmp.replace(new RegExp("<html.*>((.|\n|\r)*?)<\/html>", "gmi"),"");
      if(!add) {
        subHTML="";
        subSCRIPT="";
        subCSS="";
      }
      if((tmp_html!=undefined)&&(tmp_html!=null))
         if(tmp_html.length>0) subHTML+=tmp_html[1];
      if((tmp_script!=undefined)&&(tmp_script!=null))
         if(tmp_script.length>0) subSCRIPT+=tmp_script[1];
      if((tmp_css!=undefined)&&(tmp_css!=null))
         if(tmp_css.length>0) subCSS+=tmp_css[1];
    }
    if(filetype=='.js') {
      var tmp_script=tmp_area_all.match(new RegExp("<script.*>((.|\n|\r)*?)<\/script>", "i"));
      if(tmp_script==null) tmp_script=['',tmp_area_all];
      if(!add) subSCRIPT="";
      if((tmp_script!=undefined)&&(tmp_script!=null))
         if(tmp_script.length>0) subSCRIPT+=tmp_script[1];
    }
    if(filetype=='.css') {
      var tmp_css=tmp_area_all.match(new RegExp("<css.*>((.|\n|\r)*?)<\/css>", "i"));
      if(tmp_css==null) tmp_css=['',tmp_area_all];
      if(!add) subCSS="";
      if((tmp_css!=undefined)&&(tmp_css!=null))
         if(tmp_css.length>0) subCSS+=tmp_css[1];
    }
    if(filetype=='.html') {
      var tmp_html=tmp_area_all.match(new RegExp("<html.*>((.|\n|\r)*?)<\/html>", "i"));
      if(tmp_html==null) tmp_html=['',tmp_area_all];
      if(!add) subHTML="";
      if((tmp_html!=undefined)&&(tmp_html!=null))
         if(tmp_html.length>0) subHTML+=tmp_html[1];
    }
    if(filetype=='.token') {
      var tmp_area=tmp_area_all;
    }
    var lsys=Les('system');                                                   // lsys (integer) from web page, 0 - Generelt, 1 - D6, 2 - GURPS, 3 - Mutant, 4 - TL, 5 - B5, 6 - WoD, 7 - WoDv2
    SetSubHTMLStorage(lsys);
    GetSubHTMLStorage(lsys);
    if((filetype=='.token')||(filetype=='.txt')) {
      if(add) {
        var tmp_array=tmp_area.split('\n');                                   // One token per line in textbox.
        for(var e of tmp_array)
          ModToken(lsys,e,false);
      } else TokenArray=tmp_area.split('\n');                                   // One token per line in textbox.
      var tmpstr;
      var t;
      for(t=0;t<TokenArray.length;t++) {                                        // Remove leading and traling speces of tokens.
          tmpstr=TokenArray[t];
          TokenArray[t]=MyTrim(tmpstr);
      }
      SetTokenStorage(lsys);                                                    // store tokens in cookies for system
      GetTokenStorage(lsys);                                                    // Get tokens from cookies, populates global token name array.
    }
    if(text==undefined) Hide_Token_Edit();                                                        // Hides token edit textbox.
    FillSuggestList('dummy');                                                 // ????
// <html.*>((.|\n)*?)<\/html>
    console.log('save_token_Edit_out');
}
function Hide_Token_Edit() {
// Removes token editbox from webpage, and setts focus back to dice text input.
    document.getElementById("token_edit").innerHTML="";                       //
    tfocus_terning=setTimeout(function() { document.getElementById('terning').focus(); },100);
}
function Show_Token_Edit() {
    GetSubHTMLStorage(Les('system'));
// Displays token edit box on web-page
    document.getElementById("token_edit").innerHTML=
    "    <table><tr><td>"+
    "         <textarea name=token_edit_area id=token_edit_area><HTML>\n"+subHTML+"\n<SCRIPT>\n"+subSCRIPT+"\n</SCRIPT>\n<CSS>\n"+subCSS+"\n</CSS>\n</HTML>\n"+
    TokenArray.join('\n')+
    "         </textarea>"+
    "       </td></tr>"+
    "       <tr><td>"+
    "         <input type=button value=Save OnClick=\"javascript:Save_Token_Edit();return false;\"><input type=button value=Close OnClick=\"javascript:Hide_Token_Edit();return false;\">"+
    "       </td></tr>"+
    "   </table>";
}
function Null_Token(lToken) {
// returns true is tokens equals nil or null, not case sensetive, ignorering leading and traling spaces.
    var lowlToken=MyTrim(lToken);                                             //
    lowlToken=lowlToken.toLowerCase();
    return ((lowlToken=="nil")||(lowlToken=="null"));
}
function TokensToDictionary() {
// Converts global TokenArray to dictonary and returns it.
// If it is a normal token the value i a string.
// If it is a compoositt token like Link:Off{Off:Null}{On:1T} it's
//    a array, det first element is the tokens value, det second
//    element an dictonary of the the supertokens values.
//    ['Off',{Off:'Null',On:'1T'}]
	var dict={};
	var sdict={};
	var stmp;
	var stmp2;
	var lT2;
	var t;
	for(const lT of TokenArray) {
		stmp=isSuperToken(GetTokenEnd(lT));
		if(stmp.length>1) {
			stmp2=[];
			stmp2.push(stmp[0]);
			sdict={};
			for(t=1;t<stmp.length;t++) {
				lT2=stmp[t];
				sdict[GetToken(lT2)]=GetTokenEnd(lT2);
			}
			stmp2.push(sdict);
			dict[GetToken(lT)]=stmp2;
		} else dict[GetToken(lT)]=stmp[0];
	}
	return dict;
}
function token_export(par) {
    setTimeout(function() {token_download(par)}, 500);
}
function token_download(par) { 
    var txt='';
    var ty='txt';

    if(par=='token') {
        txt+=TokenArray.join('\n');
        ty=par;
    } else if(par=='ztoken') {
        txt+=LZString.compressToUTF16(TokenArray.join('\n'));
        ty=par;
    } else if(par=='html') {
        txt='<HTML>\n'+subHTML+'\n</HTML>\n';
        ty=par;
    } else if(par=='zhtml') {
        txt=LZString.compressToUTF16('<HTML>\n'+subHTML+'\n</HTML>\n');
        ty=par;
    } else if(par=='js') {
        txt='<SCRIPT>\n'+subSCRIPT+'\n</SCRIPT>\n';
        ty=par;
    } else if(par=='zjs') {
        txt=LZString.compressToUTF16('<SCRIPT>\n'+subSCRIPT+'\n</SCRIPT>\n');
        ty=par;
    } else if(par=='css') {
        txt='<CSS>\n'+subCSS+'\n</CSS>\n';
        ty=par;
    } else if(par=='zcss') {
        txt=LZString.compressToUTF16('<CSS>\n'+subCSS+'\n</CSS>\n');
        ty=par;
    } else if(par=='ztxt') {
        txt='<HTML>\n'+subHTML+'\n</HTML>\n';
        txt+='<SCRIPT>\n'+subSCRIPT+'\n</SCRIPT>\n';
        txt+='<CSS>\n'+subCSS+'\n</CSS>\n';
        var MyTokens=TokensToDictionary();
        txt+=TokenArray.join('\n');;
        txt=LZString.compressToUTF16(txt);
        ty=par;
    } else {
        txt='<HTML>\n'+subHTML+'\n</HTML>\n';
        txt+='<SCRIPT>\n'+subSCRIPT+'\n</SCRIPT>\n';
        txt+='<CSS>\n'+subCSS+'\n</CSS>\n';
        var MyTokens=TokensToDictionary();
        txt+=TokenArray.join('\n');;
    }
    if(document.getElementById('passord') !== null)
      var nam='SL';
    else
      var nam=Les('navn');
    nam+=token_GetNowDate()+'.'+ty;
  
  
    var pp = document.createElement('a');
    pp.setAttribute('href', 'data:text/plain;charset=UTF-8,' + encodeURIComponent(txt));
    pp.setAttribute('download', nam);
    pp.click();
  }
  function token_export_save(par, system) {
    var txt='';
    var ty='txt';

    if(par=='token') {
        txt+=TokenArray.join('\n');
        ty=par;
    } else if(par=='ztoken') {
        txt+=LZString.compressToUTF16(TokenArray.join('\n'));
        ty=par;
    } else if(par=='html') {
        txt='<HTML>\n'+subHTML+'\n</HTML>\n';
        ty=par;
    } else if(par=='zhtml') {
        txt=LZString.compressToUTF16('<HTML>\n'+subHTML+'\n</HTML>\n');
        ty=par;
    } else if(par=='js') {
        txt='<SCRIPT>\n'+subSCRIPT+'\n</SCRIPT>\n';
        ty=par;
    } else if(par=='zjs') {
        txt=LZString.compressToUTF16('<SCRIPT>\n'+subSCRIPT+'\n</SCRIPT>\n');
        ty=par;
    } else if(par=='css') {
        txt='<CSS>\n'+subCSS+'\n</CSS>\n';
        ty=par;
    } else if(par=='zcss') {
        txt=LZString.compressToUTF16('<CSS>\n'+subCSS+'\n</CSS>\n');
        ty=par;
    } else if(par=='ztxt') {
        txt='<HTML>\n'+subHTML+'\n</HTML>\n';
        txt+='<SCRIPT>\n'+subSCRIPT+'\n</SCRIPT>\n';
        txt+='<CSS>\n'+subCSS+'\n</CSS>\n';
        txt+=TokenArray.join('\n');
        txt=LZString.compressToUTF16(txt);
        ty=par;
    } else {
        txt='<HTML>\n'+subHTML+'\n</HTML>\n';
        txt+='<SCRIPT>\n'+subSCRIPT+'\n</SCRIPT>\n';
        txt+='<CSS>\n'+subCSS+'\n</CSS>\n';
        txt+=TokenArray.join('\n');
    }
    if(document.getElementById('passord') !== null)
      var userName='SL';
    else
      var userName=Les('navn');
    var nam=userName+token_GetNowDate()+'.'+ty;

    var req = new XMLHttpRequest();
    req.open("POST", "/terning.html?kom=EXPORTSAVE&navn="+encodeURIComponent(userName), false);
    req.setRequestHeader("Content-Type", "application/json");
    req.send(JSON.stringify({ filename: nam, content: txt, system: system }));
    return req;
  }
  function token_GetNowDate() {
    function paddate(num) {
      return (num%100).toString().padStart(2,'0');
    }
    var today=new Date();
    var dd=paddate(today.getDate());
    var mm=paddate(today.getMonth()+1);
    var yy=paddate(today.getYear());
    return yy+mm+dd;
  }
  
    