# 260731_R1610Z6_DCSCM EVT prebuild meeting

<details>
<summary>Ivy 收到build plan後開prebuild meeting</summary>

  Hi all,

  Kindly reserve your time to join the meeting.

  Thank you.

  Topic:

  1. BOM

  2. WO

  3. CTB date

  4. FW

    1. BOM

    2. FW

  5. Label format

  6. Testing: Leverage M2810Z6

  7. Fixture: Leverage M2810Z6

  8. Allocation

  9. Build schedule

  10. Others

  Build plan

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 | 欄9 | 欄10 | 欄11 | 欄12 | 欄13 | 欄14 | 欄15 | 欄16 | 欄17 | 欄18 | 欄19 | 欄20 | 欄21 |

  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

  | **#** | **Board** | **sku name** | **stage** | **5411 PN** | **PCBA PN(SA)** | **PCB PN** | **Packing PN** | **PNL QTY** | **PCB Vendor** | **PCB Qty** | **Type** | **Remark** | **Material ready date** | **CTB** | **Type(control run)** | **control run (QTY)** | **MCT RD demand** | **MCT
(Buffer)** | **MSL PE** | **SKD ASSY in HOU** |

  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | **Qty** | **Qty** | **Qty** | **Qty** |

  | 1 | DC-DCM | SCM-2700- R1610Z6-R | EVT |  | 411B15000006 | 316B10500009 |  | 4 | olympic |  |  |  |  | 2026/8/10 |  | 38 | 3 | 2 | 4 | 29 |

</details>

<details>
<summary>會議流程</summary>

  Ivy問Nono 工廠端齊了, 要等RD還是誰嗎
Nono:問一下Gini

  只差FW, 沿用, 不報NRE

  四字階Bom簽完了, PMC跑缺料

  五字階還在簽Bom 



  Topic:

  1. BOM（問PL/ PJC nono.chuang）

  2. WO as below（問PMC）

  3. CTB date（nono問PJC）8/9


  4. FW（問PE）

    1. BOM（問）
才剛建, 應該不會變動

    2. FW（問）
問CL預留燒錄時間給燒錄房
Luke:FWCT會另外提供嗎
Ivy:對
最後一顆料是IC, 要先問
一天收料 IQC驗料 領料
8/11燒
8/12可以上, 目前產線是滿的, ready就插入
CL:bruno系列全部都是滿的

EC預計甚麼時候發出, 問Gini
Due date:8/6release-AR:Gini, Nono

  5. Label format（問PJC）
Follow OTS project

  6. Testing: Leverage M2810Z6（問PE, 結果不用問）

  7. Fixture: Leverage M2810Z6（問FE IE TE PE, 結果不用問）

  8. BFT station: leverage 

  9. Allocation（出貨地問PL/ PJC）
請Nono update
不是SYS都開5字階出貨給MSL

  10. Build schedule（組裝順序, 測試問PE, 存倉問產線）

  參考

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 | 欄9 |

  | --- | --- | --- | --- | --- | --- | --- | --- | --- |

  | Model | CTB date | Build date | HI/ AOI | AXI | FP | BFT | Packing | Remark |

  | M810Z6 MB | 7/28 | 8/4 | 8/5 | 8/6 | 8/6 | 8/7 | 8/10 |  |

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 |

  | --- | --- | --- | --- | --- | --- |

  | CTB date | Build date | PE validation | IST | Packing | Target shipment date |

  | 7/3 | 7/7 | 7/8~7/10 | 7/13~14 | 7/15 | 7/17 |

  改
問PE verification也是抓3天嗎?
PE Jungle:用甚麼測, 沒有站點, 設備
M2810Z6不是R1610Z6的Leading Project
主板是M2810Z6, FW不同不能測
NONO:MB是R1610Z6
BFT不測

  RD插拔幾次就會掉下來
Gini PPI connetor有沒有焊好
DCSCM有USB type C connetor

  不會生產主板
MB拿M2610
小板在MSL打
沒有提供polling sheet

  後面會再給出來
DVT AP list再提供給HOU填寫

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 | 欄9 | 欄10 |

  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

  | Model | CTB date | Build date | HI/ AOI | AXI | FP | BFT | Packing | Target
shipment
date | Remark |

  | M810Z6 MB | 8/9 | 8/12 | 8/13 | 8/14 | 8/17 | 不測 | 8/18 | 8/19 |  |

  1. Others

</details>

<details>
<summary>會議記錄</summary>

  Topic:

  1. BOM：5411B1500008待簽

  2. WO：as below


  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 |

  | --- | --- | --- | --- | --- | --- | --- | --- |

  | Date | 海關BOM | Type | Sku name | WO number | Mitac PN | 連板數 | QTY |

  | 2026.07.31 | 首次料號 | NPI | SCM-2700- R1610Z6-R | PHDA2607666B | 411B15000006 | 4 | 40 |



  1. CTB date：8/9 as below


  ![image](260731_R1610Z6_DCSCM EVT prebuild meeting_assets/image_01.png)

  1. FW

    1. BOM：無變動

    2. FW：FWCT會另外提供
FW EC Due date：8/6release-AR:Gini~~, Nono~~

  2. Label format：Follow OTS project

  3. USB type C connetor需檢查有沒有焊好-AR:QE ~~chin-lung,~~ OQA paxon

  4. BFT 不測：請IE移除SFCS站點-AR:IE John

  5. ~~Testing: Leverage M2810Z6~~

  6. Fixture: Leverage M2810Z6

  7. Allocation：PJC update build plan-AR:~~Gini, ~~Nono

  8. Build schedule：as below

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 | 欄9 | 欄10 |

  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

  | Model | CTB date | Build date | HI/ AOI | AXI | FP | BFT | Packing | Target
shipment
date | Remark |

  | ~~M810Z6 MB~~ | 8/9 | 8/12 | 8/13 | 8/14 | 8/17 | 不測 | 8/18 | 8/19 |  |

  1. DVT AP list再提供給HOU填寫-AR:Gini, Nono


</details>

<details>
<summary>錯誤部分</summary>

  Fw ec 

  Fwct一樣的

  Qe joshwal 不會壓是誰

  有沒有焊好是AXI或FP

  歪斜

  M2610Z6

  Allocation pl nono pjc 

  Gini文管 ec發行

  Rd ecr gini eco

  Model寫錯

  8/9 週日8/10



</details>

<details>
<summary>問題：</summary>

  <details>
  <summary>Allocation是指分配的案子還是地點</summary>

    除了L6

    5字階存pa庫



  </details>

  <details>
  <summary>2.411B15000006成品料號</summary>

    5411B1500008
[5411B1500008 TF-DC-SCM Module Board;SBU,SCM-2700-R1610Z6-R,R03,W/BULK PACK,R1610Z6](https://i-plm.mic.com.tw/plm/?StartItem=Part%3A7ECDC450C78B48649CD306034B531AC0)

  </details>

  <details>
  <summary>nono是PJC嗎</summary>



  </details>

  <details>
  <summary>FP抓</summary>

    FP為甚麼抓3天

    假日

  </details>

  <details>
  <summary>AP list是甚麼</summary>

    ODM CM以外

    Leading project概念

    Polling sheet 測試設備

    共用

    類似t cap list

  </details>

  <details>
  <summary>NRE</summary>

    生產治具

    改gerber

    T-cap可以共用dimm ssd等等



  </details>

  <details>
  <summary>R1610</summary>

    Leading project

    再寄一個表

  </details>

  <details>
  <summary>Build schedule</summary>

    需要FW燒錄日期嗎

    不用

  </details>

  <details>
  <summary>Label 規則</summary>

    PL定義 目前沒遇到過 每個新案子問

  </details>

  <details>
  <summary>為什麼q oqa分開</summary>

    QE寫qii

    OQA

  </details>

</details>

<details>
<summary>Ivy會議紀錄</summary>

  RE: R1610 DCSCM EVT prebuild meeting

  Hi all,

  今天會議記錄如下，請AR注意~

  謝謝

  1. BOM: 5411B1500008

  2. Build plan update—AR: Nono

  3. WO

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 |

  | --- | --- | --- | --- | --- | --- | --- | --- |

  | Date | 海關BOM | Type | Sku name | WO number | Mitac PN | 連板數 | QTY |

  | 2026.07.31 | 首次料號 | NPI | SCM-2700- R1610Z6-R | PHDA2607666B | 411B15000006 | 4 | 40 |

  
4. CTB date: 8/10

  ![image](260731_R1610Z6_DCSCM EVT prebuild meeting_assets/image_02.png)

  1. FW EC (**Due date: 8/6 release**)—AR: Gini, Nono

  2. Label format: Follow OTS project

  3. BFT 不測，請IE移除SFCS 站點—AR: IE John

  4. USB type C connector 需特別檢查確認是否有歪斜問題 –AR: QE, OQA

  5. Fixture: Leverage M2810Z6

  6. BFT station: leverage M2610Z6

  7. Allocation: waiting for build plan update

  8. Build schedule as below

  9. DVT AP list 再請協助提供給HOU 填寫—AR: Nono

  Build Schedule

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 | 欄9 | 欄10 |

  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

  | Model | Build date | CTB date | HI+ AOI | AXI | FP | BFT | packing | Target shipment date | Remark |

  | R1610 DCSCM | 8/12 | 8/9 | 8/13 | 8/14 | 8/17 | 不測 | 8/18 | 8/19 |  |

  Build plan will be updated.

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 | 欄9 | 欄10 | 欄11 | 欄12 | 欄13 | 欄14 | 欄15 | 欄16 | 欄17 | 欄18 | 欄19 | 欄20 | 欄21 |

  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

  | **#** | **Board** | **sku name** | **stage** | **5411 PN** | **PCBA PN(SA)** | **PCB PN** | **Packing PN** | **PNL QTY** | **PCB Vendor** | **PCB Qty** | **Type** | **Remark** | **Material ready date** | **CTB** | **Type(control run)** | **control run (QTY)** | **MCT RD demand** | **MCT
(Buffer)** | **MSL PE** | **SKD ASSY in HOU** |

  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | **Qty** | **Qty** | **Qty** | **Qty** |

  | 1 | DC-DCM | SCM-2700- R1610Z6-R | EVT |  | 411B15000006 | 316B10500009 |  | 4 | olympic |  |  |  |  | 2026/8/10 |  | 38 **à40** | 3 | 2 | 4 | 29 |

</details>

<details>
<summary>信 HOU WO</summary>

  <details>
  <summary>信 nono.chuang (莊貿凱 - MCT) PJC 830-3124</summary>

    R1610Z6_EVT-DC-SCM_HOU

    Hi Alison,

    請幫我填一下, DC SCM PCBA/PCB的料號.

    thanks

  </details>

  <details>
  <summary>alison.chang (張皓晴 - MCT) 830-6753</summary>

    Hi Nono,

    料號如附檔~ PCB 已在ET庫，thanks.

  </details>

  <details>
  <summary>信 nono</summary>

    Hi Ivy,

    DC SCM build plan如附檔,

    Hi Alison,

    請在幫忙建5411 料號.

  </details>

  <details>
  <summary>信 Ivy</summary>

    Hi Wesly,

    請協助開立R1610 EVT DCSCM WO，預計齊料日: 8/9，期待上線日: 8/10，
5411料號待補，後需會再通知，
謝謝

    目前缺料如下，也請確認是否還有其他缺料?

    ![image](260731_R1610Z6_DCSCM EVT prebuild meeting_assets/image_03.png)

    | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 | 欄9 | 欄10 | 欄11 | 欄12 | 欄13 | 欄14 | 欄15 | 欄16 | 欄17 | 欄18 | 欄19 | 欄20 | 欄21 |

    | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

    | **#** | **Board** | **sku name** | **stage** | **5411 PN** | **PCBA PN(SA)** | **PCB PN** | **Packing PN** | **PNL QTY** | **PCB Vendor** | **PCB Qty** | **Type** | **Remark** | **Material ready date** | **CTB** | **Type(control run)** | **control run (QTY)** | **MCT RD demand** | **MCT
(Buffer)** | **MSL PE** | **SKD ASSY in HOU** |

    |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | **Qty** | **Qty** | **Qty** | **Qty** |

    | 1 | DC-DCM | SCM-2700- R1610Z6-R | EVT |  | 411B15000006 | 316B10500009 |  | 4 | olympic |  |  |  |  | 2026/8/10 |  | 38 | 3 | 2 | 4 | 29 |

  </details>

  <details>
  <summary>信 Jingchi</summary>

    Dear John and Michelle,

    請協助維護新料號Routing 411B15000006，5411後續會補上，謝謝

    Dear Ivy,

    想請問以下兩個問題:

    1. 我看到Build Plan上面是寫Control run(QTY)，能請PJC協助提供Control run table嗎? 或者這個就只是開立一般的NPI工單?

    2. 上面連板數是4，但是Control run是38pcs，無法整除

    以上兩點還請協助幫忙確認，若確定要38pcs，要請PL/PJC提供報廢部門代碼，謝謝~

  </details>

  <details>
  <summary>Build plan解釋</summary>

    PNL QTY 4
排板 4片

    control run (QTY)   
1. 要有control run table
2. 要能整除4不然就要報廢部門代碼

  </details>

  <details>
  <summary>信 thaddeus</summary>

    Hi Jingchi,

    Routing Ok~

  </details>

  <details>
  <summary>信 Ivy</summary>

    Hi Wesly,

    確認數量會改為40，已通知PL重新提供build plan，稍後補上，
另外也確認無control run，只需開立一般NPI 工單，
謝謝

  </details>

  <details>
  <summary>信 Jingchi</summary>

    已開好4字階工單，待5字階後續補上，謝謝~
齊套料報表正在run中，稍後會提供缺料

    | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 |

    | --- | --- | --- | --- | --- | --- | --- | --- |

    | Date | 海關BOM | Type | Sku name | WO number | Mitac PN | 連板數 | QTY |

    | 2026.07.31 | 首次料號 | NPI | SCM-2700- R1610Z6-R | PHDA2607666B | 411B15000006 | 4 | 40 |

  </details>

</details>

<details>
<summary>參考用</summary>

  ![image](260731_R1610Z6_DCSCM EVT prebuild meeting_assets/image_04.png)

</details>

<details>
<summary>信 nono</summary>

  RE: R1610 DCSCM EVT prebuild meeting

  Hi Ivy,

  1.更新build plan

  1. 另外再請幫忙收集DVT TU/AVL demand.

</details>

<details>
<summary>信 Ivy</summary>

  Hi Wesly,

  Build plan 更新如附，請加開5411料號工單，數量如下~
謝謝

  | 欄1 | 欄2 | 欄3 |

  | --- | --- | --- |

  | PN | Qty | SIC |

  | 411B15000006 | 29 | PA |

  | 5411B1500008 | 11 | G |

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 | 欄9 | 欄10 | 欄11 | 欄12 | 欄13 | 欄14 | 欄15 | 欄16 | 欄17 | 欄18 |

  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

  | **#** | **Board** | **sku name** | **stage** | **5411 PN** | **PCBA PN(SA)** | **PCB PN** | **Packing PN** | **PNL QTY** | **PCB Vendor** | **Material ready date** | **CTB** | **Type(control run)** | **control run (QTY)** | **MCT RD demand** | **MCT
(Buffer)** | **MSL PE** | **SKD ASSY in HOU** |

  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | **Qty** | **Qty** | **Qty** | **Qty** |

  | 1 | DC-DCM | SCM-2700- R1610Z6-R | EVT | 5411B1500008 | 411B15000006 | 316B10500009 |  | 4 | olympic |  | 2026/8/10 |  | 40 | 5 | 2 | 4 | 29 |

</details>

<details>
<summary>信 nono</summary>

  Hi Ivy,

  1.更新build plan

  1. 另外再請幫忙收集DVT TU/AVL demand.

</details>

<details>
<summary>信 雅雯</summary>

  Dear Ivy:
SMT 8/12滿檔,改安排8/13生產

</details>

<details>
<summary>信 jingchi.wang</summary>

  Dear Wen and Dora,

  以下開立NPI C2810Z6工單，請協助排投，謝謝
附件為會議記錄

  | 欄1 | 欄2 | 欄3 | 欄4 | 欄5 | 欄6 | 欄7 | 欄8 | 欄9 | 欄10 | 欄11 |

  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

  | **Date** | **ORG** | **TYPE** | **PC** | **Model** | **WO** | **PART_NO** | **Desc** | **Q'TY** | **預定齊套日** | **期望上線日** |

  | 8/4 | HOU | NPI | B150 | R1610Z6 | PHDA2607666B | 411B15000006 | TF-PWA;SBU,R1610Z6,SCM-2700-R1610Z6-R,R03,DC-SCM Module,HOU,FOR SYSTEM | 40 | 已齊料 | 8/13 |

  | 8/4 | HOU | NPI | B150 | R1610Z6 | PHDA2607666C | 5411B1500008 | TF-DC-SCM Module Board;SBU,SCM-2700-R1610Z6-R,R03,W/BULK PACK,R1610Z6 | 11 | 已齊料 | 8/13 |





</details>


