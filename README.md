# DM32 Web CPS & Flasher — Open25-DM32 (P25 / NXDN)

本fork目的是干掉有线写频，目前已经实现蓝牙BLE连接无线升级固件和编辑写频设置；

相对上游原版，只修改支持了蓝牙连接方式，上游版本更新后再合并支持；

## 说明

1.上游版本刷固件和编辑信道设置等只支持有线连接，宝峰自己的k头蓝牙模块又只支持自己的软件无法用于三方固件；

2.因三方固件开源，遂产生修改源码支持蓝牙无线烧录编辑信道设置的想法；

3.最终选定蓝牙透传模块DX32-PM1AT，使用修改后的烧录页面速度比宝峰、ARRBEE蓝牙K头模块都要快；

4.内置焊接实测发现DM32开机就同步给蓝牙模块上电的，DM32的串口工作不正常；

5.经过排查，发现让蓝牙模块延迟上电，即可正常工作；

6.设计VCCDELAY小板，打样装机后，达到了延迟3秒给蓝牙模块供电的效果，同时烧录固件功能和修改后的离线版html读写频编辑设置一切正常；

## 资源汇总

1.蓝牙透传模块 https://item.taobao.com/item.htm?id=1048688786221 （理论上任意蓝牙透传模块均可使用，我选择这款是体积做工速度方面验证OK，可以按个人喜好选择）

2.VCCDELAY小板嘉立创开源硬件平台 https://oshwhub.com/osagem/project_qdtlkzfp?jlc_vid=RwVbBFNSRARaVQcAFFlWAVcCEwVZBlVQRFVeUlZfRlQxVlNfT1BZVldWQFBeXztWKAkaExQVTU5BCBcOAAkbBUoFGAxRDQlbHxQMSQMF

3.咸鱼VCCDELAY小板 https://m.tb.cn/h.jyuLN58?tk=4QfC6JYqcCB

4.固件烧录与在线编辑器：打开 https://osagem.github.io/dm32-web-cps-flasher/en/index.html 即可像上游原版一样蓝牙刷机、读写频、更新卫星资料；<del>克隆本仓库后无需安装任何依赖（只需要系统有 Python 3），在仓库目录运行 python3 tools/serve_flasher.py --no-browser --port 15973 ，浏览器打开 http://127.0.0.1:15973/flash/ ；Windows 下把 python3 换成 python 或 py -3 即可</del>

5.<del>卫星 TLE 更新页面：启动上面服务后打开 http://127.0.0.1:15973/en/satellite/index.html?check=tle ，点“Use AMSAT daily TLE bulletin”加载星历（本地服务会实时从 https://www.amsat.org/tle/daily-bulletin.txt 拉取最新公告并缓存到 data/amsat-tle.txt，断网时自动用缓存；拉取不到网络时可先手动下载 bulletin 再用“Browse for TLE file”选择本地文件），选好卫星（最多 10 颗）后点“Push to radio over BLE”通过蓝牙写入 TLE，或用“Push to radio over USB/serial”走有线</del>

6.离线独立版蓝牙读写频、编辑设置html文件，本项目内 “downloads/codeplug-editor-en-ble.html” 可将该html文件发到手机上，用chrome打开，用手机读写DM32的配置信息、频率信道信息等

## 注意点

1.因上游项目更新后还要合并，本项目更新可能不能及时更新支持最新版本固件；

2.其他三方固件版本未测试

3.其他上位机程序未做测试

4.理论上，VCCDELAY+任意蓝牙透传模块都能用于K头，或者找对对讲机主板上的串口焊点内置，大伙自己尝试，有的设备串口可能不需要处理模块同步启动影响就不需要VCCDELAY了

## 更新追踪
当前跟随上游更新至固件支持版本 NXDN-P25-DM32 2026.12.31-dd50285f（https://github.com/donttellmeimcute/DM32-nxdn-p25/releases）
