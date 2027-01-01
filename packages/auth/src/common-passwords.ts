import { createHash } from 'node:crypto'

// 흔한 비밀번호 가운데 12글자 이상인 것의 표시(소문자로 바꾼 글자의 SHA-256 앞 6바이트, base64url). 더 짧은 것은 길이에서 걸린다.
// 원문을 싣지 않는다. 목록에는 사람의 이름과 생일로 보이는 것이 섞여 있다. 흔하지 않은 것이 겹칠 확률은 1조분의 1보다 작다.
//
// 출처: danielmiessler/SecLists(MIT) f79c915의 Passwords/Common-Credentials에 있는 두 목록
// `100k-most-used-passwords-NCSC.txt`, `xato-net-10-million-passwords-100000.txt`.
// 다시 만들기: 두 파일을 합쳐 소문자로 바꾸고 12~128글자인 줄만 남겨(`$HEX[`로 시작하는 것은 뺀다) 표시로 바꾼 뒤 정렬해 겹치는 것을 뺀다.
const MARKS = `
-3YdtYmU -416vYoA -5Hw_5q_ -7Yzeiun -BWuYXw2 -CQSfDnP -FydoUFr -GiwIUUF -GxNEC6m -OGRlPPy -S60fqm6 -UH1V-6J -VK3S2CD -anzn3zP
-bAIFhu1 -cPOOaoN -hYhy-rK -kAWLYhY -kYJGnyg -m5eWhio -nBTySJc -oMFvccp -p9RM4iG -vCSG2Ej 00R2UruK 06HxM4Nj 08bGvk36 09fKPQ-I
0CFIlF8o 0E4lX6S9 0I9BKfTm 0NrEyVeM 0SpNU-L6 0Sv4XM9U 0UAFE-hC 0XRuHOnR 0ZdlUfE9 0ak9-iZ5 0bNwf73G 0cOvOHbR 0cSFhM6B 0gJXyFwd
0gmrgie7 0hDzasBP 0lsbU_7a 0pqr5qim 0x_uMUAV 1BNgPDFg 1GyMtq9K 1J9S1-FS 1LRYZNnW 1MQqFBTW 1N-kBL64 1Ng4dTcK 1OFplN-Q 1SR1upSS
1X0TmhiL 1dOvShDF 1gbWN449 1iSzOzR2 1ig1fldd 1lbHylpx 1oLtTKTZ 1oa6Akrs 1uDTTvFj 1uPIP4JV 23rZUDNu 24tOZDA_ 28QwrbWW 29zwG_Us
2CCFyO62 2EWqBsNp 2EqaaysP 2GyGUbeU 2K7MZSzk 2Kr8S4R8 2QWvE6gD 2TPFhBA8 2_wD12Ky 2iRuQPCs 2iWs-0xd 2jbja48K 2k7DNYoQ 2m3J2OGA
2ol956Qx 2uJyOnrz 2vzOTH7U 2x7i68H1 2ykuvW0O 2ywn834e 32-5cNmk 34V-Fa8U 3AiFCR35 3Dw1WWZJ 3G8xMMNx 3I6PGJEc 3KHmOe97 3KIbqVH5
3LCThQBe 3RDWGrjZ 3YIHjDTr 3YVFv5jj 3cl9TF0H 3gXxPE9K 3kWVpGF9 3lJILM4g 3mJ4q57R 3mxaQ7qj 3nNQcIP0 3p7bIETQ 3rXt4kK8 3rd1Kim5
3uUhB_vm 3vq7g3Z7 3zI-ygsH 4-UoO4GX 42-r2h8D 480VAHYx 48prIl6m 491v24oH 4AD0D8Ts 4CPJ-KAp 4JjH-yI9 4NuRo_CT 4SHZrJJU 4SuC0djX
4WiJe7ST 4_O246Cl 4bQ2iewu 4cbUfZ1h 4cpmvt8p 4dNi5_nj 4np2hrgC 4rluZA8S 51IA2baN 53O7XZAm 59IGlAKe 5ABeLBV4 5CjNDw27 5E_3DPEj
5Gtw0zDr 5JozIW0Y 5LNp3y8b 5LcGVuGo 5UaHxy8V 5Xd_9fw4 5XtSaYgl 5_GylEY0 5__NK_6r 5b32k2ZK 5cQe-x53 5fp2kcLJ 5iioG4Ah 5jgYAZH7
5kWRlclO 5pX_MKAd 5tcSd8ah 5x2Bh1zu 5xTMsjpR 5zKlbiTb 5zSZd1Ma 62lkAE-M 65mS4A7x 65p2UM1T 6A5PQqvK 6DF26u_M 6DNWMF6m 6EsTr7XP
6FjJBYYS 6GGy6rZ5 6NXRuQ_7 6PENofXd 6PGtK96j 6QDwwKQK 6Ut2XPMt 6aL00OHw 6abgVwD0 6e7NLwoC 6f4s2ijh 6ikA-cbu 6joccsle 6lKmqJkP
6lWVzeiN 6n-M9Ghk 6peeTSt1 6wzsIgm2 6xNnposF 6xtIxD-B 7047-XnU 71Ks4JDM 73SOf-Ts 74fMAyiA 77I1nhi7 79WMUNWL 7FZzBKYQ 7HGlfke2
7JIzz6zg 7O97HmTH 7Q0VMyNg 7RANmIb0 7XKUVFi1 7_pANCdz 7am_udXh 7cI41Lfp 7cQ93Cgz 7dihl_76 7ii7HOuI 7kG2ZVs- 7rBaleNr 7unG4ZBv
7vRJGK1B 7vocfgyW 7y2WAmlb 7y3wtTnG 8-3U9Pww 8-rFbqRk 83FDE_Hn 84TA5PiN 87LOGkh7 88iAEqyD 88lVTA2V 89CCxsoI 89CYSaO6 8B5zrXWj
8FgzRJqJ 8IvXA_hq 8Jtk-4qy 8K8VNsK1 8KqZEOuQ 8Osokybt 8PP8zbOS 8VdsW0Lv 8Zfx7Ov- 8bXLgTwi 8byrHLSv 8dET-cCA 8fpdbCZC 8iN3BL50
8iXXltJa 8kq8NLE_ 8lFcEz-y 8o2zblaK 8osXxChG 8q88jgAh 8uvVYlbK 8vuxkLUx 8xzUyKO8 92YmYVFh 97EVCfTW 97JixVwG 97zS1ONy 9B9-X7Bs
9ESMW-G- 9HWfO45l 9JyLRDWO 9K4oaiE1 9KHFUdFk 9Lm4j_do 9OF6Wnaq 9UCM2nw7 9URNqshl 9YXjoMeX 9YfU1YZg 9ZV-Qx-G 9d4L3Mec 9fHOjyXX
9jDISIvy 9kSz0HcC 9l5QoCtm 9qAOW9bw 9rF3s7_d 9sPRt-uj 9t0iTMNP 9uLyyFR5 9vXQ8Lhu 9xApE5M9 A-ImdnR8 A1XWPNs8 A5rRC6xb A6-lB659
A6n94KyT ACX3VwTw AFSn3p1P AHf25iFX AIM0DVKk AKEkKpDs AKa3LUCJ ALR3dSD7 AM_kbSur AOOxYn_L APY4L4Rg ASLd667r AVAA9LWM AVNhAX3D
AYTSjnw6 AYbheQUk Afccmiur AgoVQdiz AihFnxp9 AiyD6J5Z AktMLyeS Am-fX8VW Ank6rnI9 Aofm3ieY Ats4p202 AvUUgvVy AwB-kJb5 AyzBH-el
B1VqonXX B1jcRh8p B1wyNF3Y B72cgyY0 B8SRdBp4 BAX6i8-2 BD3_jtpm BDEBmgYr BFAcAIlV BGDj5ypQ BIXfLDr4 BIbTNCKp BJWfqIEJ BMRK0And
BMzGdEVf BNvdF3sk BRkl0D_Y BTQUFSSx BZYEkhFb BZqc7IGl B_UxYgNn BbtDKkv2 BiXlv6Ee Bkf0sL_U BmrWkKaV BrJ5cGBS BrZCIZjR BuRd8oCQ
BxGo0gqY C-EFBuBe C2fGSk6W C30K1mM9 C4xfiwpb CAa6UML2 CGs_8kSH CM99tIwc CPdn-GdL CWunfGiL CXy2wyWu CZOPkSjQ Cad_ROuO CcQ2IqWk
Cf4FlVo9 CfunlD4i CgqAt0wz CkL_P9GG Cmcki5rg CmgGIrZi CqgV_7Ph Cx2_8nFK CxqxzCBF CzXEDwdn D-LC5e8D D282WTfL D3PTa0sz DAG3Mxym
DAO-Pk8A DAvqzviH DW_924eX DZQEOF6l DaC5Q_Mi Dcz_JoO7 DeBeRbnf Dgv9pfVh DjyxN6Ri DpRWx8g7 Du4YVImh DuB0g49U E5ECz9x8 EH3c6tVg
EJRdEN-H ELpGatN0 ERFTYkEm EX1_gUg_ EfaqT052 EgNQRsSM EgdlISAJ Eo7cuB4q Epi0BcFr EsU3hu_8 Eu53Rt7N F0F-v-Bl F0elfdoY F0y3USFJ
F4cyJzGn F4n5QS7k F6JMm1KM F8_fsP9y FIAQb6oj FIZKaiPe FL3Nb9ZB FLvj9yZI FQNDQxzt FQVncBQX FRrdPlmd FYy3_mk8 F_KUXHMs Fa-JUMiw
FecNaI2P Fi58rA_T Fkb1qfjB FmjBH7gd FuU56IOi Fz4ySMmI G1Z4tbOA G3T9gp3e G3kqjOVb G9CjO2YF GAPGoz0m GF79TOh2 GFF79MVK GFR1XADN
GIdiR-YM GL9u3ISA GNDYW9pZ GUgovfg4 GV25_i-O GViZMLZd GZHtdg8t G_5roDQQ Gc0ynyK4 GeQlB709 GghkLI57 GifKO4jv GmhC_8to GmvU2ded
GqHX6UUn GwHjChn5 H0VOjOjX H0qObDuK H1qJLX4V HAnPFs2z HDEt1kJq HGmdBtlm HIgWjFJy HO5G7VT6 HShxXkzX H_CTiEZH HakTOrnb HeYguC71
Hih1Rsti HjDsjFK_ Hju4lHVv HmP0Wvax HuLojkCm Hwouy0Ev Hx-dqQZw I4VHF6V0 I84H_ofb IBnDvW8Z IDdk4wB4 IE8upgUc IEvZj0no IFmu9HmW
IGNyYHqS IMbaFEO1 IOOMHXBO IOfC6Jgn IOnBQizT IQaUKRs2 IUa16j2k IaqeWnt7 IdD0oBxD IdkX4dLn IeGYQEWY In6w9T6F InYPW5J2 IvP5t2xl
IvWUef-L J-7Pl_MN J3pgFLCZ JBUiT_E8 JD0CPMKy JHRRn3ep JMqtZiVk JPT1oBVG JQFnDNBs JSfVzuKu JWahjNHq JY_7bz7z Jb8fKqhl Jg9S5sMA
Jho1Hod3 JiiNmQRc Jkx51siD JlF1IF-6 JlTKHYHm JmkdLXSI JnXnMonA JsonbNPT JtkBygtm K2NT5WLf K6v-THCK KCZUEVNh KDrXhYia KGHvaW-l
KIn1Rq-n KJ0vwgJn KKuJUVzi KNnnu7-B KO2tIRFo KOk1oGcL KSksAnlo KSlSP1C1 KSniL0ix KUOlZ7wF KWiED-5f KcnDDgYE KdobHkOX KeEhp1wZ
KhrImWFP KjM0nn5g KkfXr7-8 KmKLRZOF KwqMI0u5 KyF_0m8F L-928T47 L0ac8Aci L19s5a4w L490GbkP LEAgk_Vm LEBRjkKh LHlJ3KQj LL8zjLqu
LLOAnuPt LMWA8OHp LR-dsTkg LVQ7vBK3 LW7fi3CK LYpBMieq LZBmXjMW Lisk-O5A LpZo6YUy Lvp3ra9m M-HMrWNZ M0idJJt5 M2siYjHN M4G3o7WK
M4NaWkqF M735BEiy M7HIolhl M828OHKz M9c-I0Ec MABfVs8v MDRuzyYk MEesuhNG MFXeDnQp MIlY6GXM MNvJ7HJA MPU63jNX MPy0Xqbg MSzrHl2H
MVEIQob1 MVsgXm8f MZuuKP5O MfYed_JX MjjSsDJl Mon34USb MvCyTBIh Mwh3HLGx N-ctVHhL N9b7lC0x NBjZRoJO NDx5He2h NHyaOpHO NICmePC7
NJ6jPSD0 NLjgkkWa NNzhKj7v NOEYK4oX NOrCxXvj NV8gOPD3 NbbQqqrj NcrWX_As NfkVZqaH NieZllxQ NnlUdIpN NoTPfUyr Npp2MI_6 NqoVqI56
NsCWWkxd NwCt8fJf O02i4o6- O0hKzSpj O1HMEnaA O2YE0xAJ O3k-gOYF OJ1EtXak OLh7ENCN OOsYO3iz ORIOT7p2 OTQsxB15 OUiEMvhQ OV8pEHMc
OWAzOom_ Ob0TBG98 ObQ3js_V ObQEwY94 OeJ4MZ6y OfqS_v4u OiLKtHLI OldFoF-H OoxvuXuX P1wLX5wy P7FyiWsX PFvbpOgy PG-KrEAW PN3iQzp0
PWjZmd4Z PbxrL2_G Pckadn3K Pdjdp7jP Ph9CHQy3 Pk3Iy5_O PqRWtLPf PxPagRu1 PykvCZU9 Q0b_kvW1 Q3mx0goF Q5CHSC0h Q5o2MZ_O Q6Uw6x5Z
Q7VnE8qZ QA45ut0H QAMRtnhu QCvSnDhn QEreIqxR QLOEEc7r QPWYzHZV QRims70K QVJQ_AUq QXA_6etm QZTRcG7R QavMr_Ub QdAvO_d- QfvrRvHK
QgwH8YpQ Qhx213Vj QoXWacyO Qq8gUosW QqX0lcbF Qsw5oRYO R-YlB2Do R0zN6oGo R1Wyacse R4-c__x4 R7l9zLLS R8ZHsGHO R9r7aw9v R9yP_XUI
RCfd-iAc RClLxJpR RF3sQ3fw RFcfp9Uf RM5nPA97 RO5MDIOz RTfjSMfu RamDEH40 RbCHFr89 Rchr_8uR Rd17P_B- RqKBzTVJ RxcveXp1 RzQ7aZDA
S7XtUuVk S8g-C1Tn SB7DEMKn SF1naOg5 SH5CDJ3r SJH4VkgK SRTKy2wI SSKwtrV0 SVaZ8DPN SXTr97gK SdYhMl61 Sp1W4nO7 SpxT3tKa Sq83IwXG
SrWBHoqg SrrBbl1s SsH1rv2b Sss-YmQc Sw52rOLx SzNlxkQe T1JDEwks T3VGelLb TC09Nj-- THPWx311 TKMDo799 TVTaat2f TVUYcU5p TW7qPGvf
TYuV9TgB TbsYaFsl ThsS4r3F TwYBggFp TySMx7WL U4jSnjsP U5Rro8MS U6YMlDbZ UDv_ptOs UFy6TCur UJ00zPcM UL_uSccG ULs7WCQW UMEvtDBI
UO4zXWup UPSAl-Pl URsYjqku UVu6nfUM UWao5BS_ U_xJNP41 UbdjaLOG UdW4SXoh UjryrxH_ VK2nDkPX VMwUVgeE VO8nlpyE VOQqCrOT VPpl8z7V
VU-kK4mj VVuAry71 VXqul46c VZeedgdi VcFAEhxj VeO0J_ZB Vg0j1_Fx Vi1KukzB ViEngoRo Vnp_EYXa Vp0P-VO8 VpnNJ_dp VqRHRp0u VqTi3l-n
VtMsQUQ0 VvSuNWOE VwhyHEcQ VzBCIS2H W0BicumJ W3c7BXHa W6EC3ISS W9etsCRG WAtpByQ_ WESL5NJ9 WG_JejRL WLqjxUr1 WLwdPuK_ WMax0yZT
WOCYxMlF WPl0C3fL WW0VP9UR W_op5DX6 WeIPaUVi WfJx9jCT Wf_hKnDf WjJBCFCK WqDJQT4r WqDq5Sga X1DdcnTv X1cqDaQD X5cCeazi X9YFXARw
XErmPxrc XI-vB5xY XJGxkQFx XMyXZqOk XN0vZQqm XNPmQmdO XS7NSbjH XVpwoteI XXvbpvj7 X_7S4b1W Xg3oK2Vm Xi3d6TrK Xk_467X- XlpEfLWa
XmEOa02C XoG1SgF5 XpKG2oJh XspIkdry Xtx784aA Xv3SVBNT Xzs7YUlX Y8l4zhq4 YGvkvn2k YLkFVtcY YMWOtghZ YMi7bYkP YXA0wi22 YZYEa3f5
YZhzEgwF Ym2Gq5E9 YmXbDIxd Yr9wXOnG YrLdJVia Ytm1ayOp YulqXaJJ Z6qyAxe0 Z76ybqU- Z9cQpZCg ZA_lVw3h ZGdlgLDc ZKgTa-2B ZbyGf2j_
ZfKprgtD ZnjUPnQt Zo8DGmjY ZrETKgFz ZrU3SgEG ZseC6Plb ZtcrSOTA ZvH6gy1h ZzSYgPIk _-ww876u _3mewcfj _4EeDgXQ _EqsfcFA _HyXEWWA
_KJ3axoO _Kx2tLLJ _MoogEXt _Tcv3hWY _U5-geH6 _XMhxAX4 _giFpMrd _iE2yxiz _j6Rr7Cl _pLo1saw _tNttdaM _x3WrMq6 a4QZn1Y5 aGc6PUy4
aMHlW351 aRAmkJBv aXB-bRxa aXRV7E0I aZQRnEqq aa2kCIei aaXXNYgs afGz9q66 ahkM1O4D asQds6Sz asWf1bNI atZloD3F auIXFkoe avEQrGA-
awqHnu2r axVxMkDo b-EyssrM b617Euss b9IuQagx b9gs8kar bEpLy0A4 bF8oWp7b bIb7r8pW bIeYGvNA bTH22fvt bTuDekhC bULK5AFy bVCO0gI1
beLUs2OC boClvx9u bqDipIQp btZF7w4a bu37ltcn bunJO9Q3 bzoeQZSV c-4p0oWi c0duOCYx c5jPEPKa cAilD2lI cBu_2_SB cExFnGcy cIjiCl8c
cJDBSbtI cM3P-YVl cORI7zCZ cTwIxDfY cUHdXSeD cVqXSRxq cW-f-Skx cXmwswmI c_TLTPPK ckcReMhf coH7ma4C cp72Qrni d1omnG96 d1ucIAAC
d6iqLypT d7kOfpl4 d8rsHzzm dA_PdxT7 dBy4xkSX dDBWFrK8 dDqVPFEU dE1wUobA dHrnaqzn dK8eou_c dMK2isGt dNragaGc dNtoEV0Y dTDzz6xg
dU33Tg97 dXaEIzzL d_TAtg7p demQMb8L djFgjWDJ djWRkbuM dkQLbtUU dlrZ9Mfm dlxf5rRl dmvZYUwT dn_GTOMd doxa667d dusXqPsX dv3LXvTI
dy8P4bJu e7w0FUE- eAsQz6qs eIAGyvU1 eJuZ6SpL eLadHaig eP2L5alf eQUg7Z_o eTrBvR12 eWP5GRug eZNJmCYp e_ICeu95 eaIDc8Ws ecLCKAr0
efeSjz3r egGt6kuK eioWlEPT ekg1MzDJ elHQZKGi ellWQqzt emt9O1kA enrb7Gas eoJLt0-y esLhR0py f56yKFY_ f9BvDiph fDbFsPtr fEnM3P2i
fLB2elch fcrJGqyR fcxPiomg feohijg1 fhfzd5z8 fki4IPTI fp2iHuJp g3A1SQ8I g3JkiKGx g6_qUtkd g87kF9A- gBSQMHFd gDf1HKUf gNqfiAiV
gOW1pVTM gSimHXY9 gVEt08LE gWogmzk5 gXSgXU4m gYmuyub9 ga44oNTw gdBv6RZh ggbSLwQ3 ghooAgWq ghx4P4yV giNKPeUg gjXANKTe goehApSS
gpo0Jzb4 grpwG8gf gtwAQ5l8 gvczbpYg h2jO0l5j h5bCK3qQ h5e9TwzP h8PYBKSk h930NgPS h9l9FebD hCSAgczi hEFoxt5B hFul5BLQ hGBzcd5J
hGFbGnvX hHZb16ZI hJR-Q7wj hJXlcFP9 hLauZUuW hMOQ2tXt hMk3LQhW hN4TaFZY hNxrXW40 hOvBuseH hTzmbO_N hdvlqeaB hhZYOCrr hlli3Yje
hmJGfcfJ htHkWmkw hu3ZJ4Qc hyu9lIC8 i0cgpCGR i4GMsycP iFJSi0n8 iLsNjS3A iPWd5Icz iQekmbVK iS1GSJn0 iTACfTsO iTUmIaLl iXsxIHLC
i_TexUXh ibAKLt9t idMVq6f4 idl0O3k7 ieUt88Qy imvmoeBd iujeAi4i iukC3QkR iummxnyI ivWWroym ivv9uNvl iy4MxS-M j1oAtWox j413nHxK
j5jvHyYA j6Cs9iM7 jEcCCWuF jFyufA3Q jG6W96tq jJi_OH6b jOym_kMh jSlOtVbf jSzDmMeF jYSnUZm_ j_2ZZDNJ jflQJlOP jgh7NAEg jigv6K2M
jjpLrfQc jl62A0gv jmJihlOA jsAvKYFY jvp2W3Q4 k-Qt1IOB k4SB6uJZ k9YpMB0o kBWzUCoh kHfRr2nH kJPBdvxo kJzeSic- kK7VqN96 kKiov4QC
kPn22_Sf kSWMk5t_ kVoLsu7a kbJxqdna khBIh2d6 kiS60Fx9 kiam3ocr klBrONFD klMim0dK klsTp--b kvAG7lW8 kw7U0cZ9 kyv8udLq l2PxJyi8
l9D4tlgD lA_wLTtv lD7-0u6h lEILKnjO lFcpmyms lFn1c6wW lM6jBeKp lT2kHTcn lTEk9ZZQ lY1RYCu_ lZpSXtSe l_jdamSE lbOvMJkm lbb-FbPP
lc5w2e3j lcSovp0_ lfGiM3MZ lkh7Rd17 lmwu4tKm lqHbeEqa lx0AYLIv lyrRoT0K m3X4CAa9 m6-whcUM m7_LQ9XR mAKnSaiI mB-eQ1-1 mDV2-NY-
mI-nRnnP mNXsBTWj mRfgDwVR mVE1vk46 mbYIhTep mmIu6vSm mmWdFJmQ mmtG45SQ mngFToRg n0wnkH0C n2yTjvBr n4Cl4UAX n4nV9ST9 n5TqfpCW
n9jgLPB8 nB92nPC_ nCAA1E2N nD9eELKH nI9aSnd5 nK8khiPb nKE-RyUj nXXKc4yN nZ0M_-u2 n_gElE8E nbjNaXqJ nhXsgQ0k nlonFPd8 nnrDF7gt
nokfic76 nt10Ev5l nu1C0H4p nua8piEy nwWzbjW1 o1kNgu5K o9FqiKYp oBuLE8gs oDZHVaOK oExMjJjF oLCk-dV4 oORrSNkl oTZyPxmP oXNEBirx
oXYVnYDj oYrE5vvT ocqf-O6E odFgIvn6 okVv8GHE owRm_Sct ozpzfTg- p12DWHdW p2JWtkj_ p8P84K84 p9NR8945 p9PH5e9M pCu9MnQO pD85QkpP
pEIQZwMG pKTBmYqk pL1PLWd- pLWaOTsQ pN1WWOwC panwwXjq pbdHQybf pdgv_DtC pe5w8VIl pgOXSuSz pi7LjE-W pievSUPD pjgzh05B pmLJUW9Y
poBAeD8m povzsv7V q3E6dCPW q4O6m87b q4ueArMm q8SG2DrS qBmtdvmw qD_3o5Cp qEFSND5k qH88My7f qJbuu_8I qLNOuI0G qM2fntVb qMahwHTn
qN1CeE8F qPGWnBKM qP_TiFBY qPuvgyUn qQogc3TS qR8Mwk_2 qSytromt qUL2dNqg qV5T7S8q qalaY6Qu qePA5ir_ qnxYPn07 qo-wg5ib qoBrEh79
qtp4FT7r qv7rppWe qvqycxD2 r1VXfC_v r1f5ohtY r2gwrnYr rBJmd6d8 rECD7QgI rFGfKK44 rHZX5RTB rPRUiJeN rWAmFN4r rXyV191P rYk3fvyx
rZkOpRT4 rZsHArxB ra-d7G_e rbgq50np rdDZ2uRM rdumoVWV rdx-lF1h rebKXADu rfGkZJnn rl3rhl05 rlrP7Xdy rrAKaGS4 rrIhZg_w ruEnHrbw
rvuy5Svz rx7Tb9nE ryl2seG9 s0Vk8cTN s4KCJXic s6AHYjfS s8Ka6ltQ s8Y48HyJ s8YbximB sB6wAIBQ sBDvM3p6 sCToQFsS sCVvDvTf sCknNGBQ
sQ5kJ4Au sQj9-Me2 sYONn0Jd s_iI_Y4r s_sohxuW sawILUuR snHnFSHS sowizQRQ sq8U9yFY sqERV-OV srY8RCKw ssN-0Zpd stE0nqP1 svqpFQpS
swyDVPt3 t4RKeCgW t7lgY0NW t8X1zUvU tAEiPyU_ tEPsVKkf tHyT6vdD tIBZSYYb tJ23f3y8 tLt_I2ri tM1kivi9 tMTY0b-3 tO87Ct-9 tR176m0C
tR5f1PcL tUZyVPMx tYZ6KnY2 tZQ-YEge tkfVIPzi tmkb0zsV tnXTBHm1 toyIBgi9 trkBAlXO ttSEWvDD tuUSvnbV u0q1TuLB u2wrwMJC u4tDvclA
u6ZU2f4K u7uwKTZv u9SxMYDF uA2k0pUO uCK7k5Ba uDa-NY_K uLIwSyGg uLkUWqUO uNqCpJXm uNxB4FyS uPA8uVR4 uTAdOeBu uTo_XnP3 uWibRuBN
uWwaA7mj uclQZA4b uhWbF8_5 uhfRdFgH unXNOeqp upST9kEZ urk1P9mJ urw9p4O3 uuebbviA v155MOVZ v64bMIf1 v8CJQCPm vFs_4y4j vFzWNGwF
vKK0Gisl vLPfReva vOKWbAsN vQhetZpV vYL28C9I vegek4S3 virdill9 voUAQsD8 vqRbCWjW vqfwiHW7 vrktJsap vrth3XaR w5DPsQBP w5rzMWQN
w7s9RC66 wBHpjgN_ wDM0CbzM wIDkJlsW wJwZJevW wMwhMWfm wQ6eO0w4 wQS74vhY wS5eW7ag wSf3qqVj wTi4yyFA wbWboMVu wg3_3aRY wgjgOTCj
wnMQbycD wo7MTsbD wpDQW6ad wryCnylR wtT0PLDp x-QCJY7j x2LX3dW7 x6MxbAt1 x8jZvLAH x99EFi03 xALRO0qh xAxDtFJU xE-5czyL xFLlh1U4
xH_hvv_e xJzwCUwE xL6-ePOE xNMI9vIK xRvBaOWF xUQHsClg xaLAosna xaXvC9Uj xbZ2yUQz xcCIEy5q xfIKZ50B xlWNLBFo xoaJszjY xqqHEBRX
xrPlEC8m xsiD7c56 xw8yFBeZ y0Lkri71 y14PrHXJ y2hLkYnT y3mwKyCv y4b6y5Ir yCB57ISi yF9nuoAm yGR5ZNsB yJAAM4sB yJbErBmZ yK3kXtZP
yKLeEKO8 yLMkeKtA yLZ5u42M yMOLnIc0 yQNOSa8s yQvA9tN9 yRKG4aqS yT5noXVD yTJA5Tvv yVz5Njn3 y_33mXDP yfCNrgOk yjNbtQAM ynaH083t
yrGOXAzf ys_VJEAD yuuoJt2J yzYlHz5x z-sZl3l6 z2WCqstT z34bFNOk z6P0R6ap z8rw94KM zBAhI0E1 zFcSmkVJ zI_xKCCj zK2zRuJh zKkYQ00B
zPgIAUNm zQKkXV_D zTQNGlxB zTkmRNkI zV4mTtNE zXlMs6JQ zazZD_UI zgRWDrfC zi78QMjJ zmQoco-K zo36KQNc zphqbLvt
`

const marks: ReadonlySet<string> = new Set(MARKS.trim().split(/\s+/))

/** 소문자로 바꾼 비밀번호를 준다. */
export function isCommonPassword(lower: string): boolean {
  return marks.has(createHash('sha256').update(lower).digest().subarray(0, 6).toString('base64url'))
}
