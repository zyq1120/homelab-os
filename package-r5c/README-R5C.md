# HomeLab OS NanoPi R5C 适配包
- arm64 二进制（RK3568/aarch64）+ 前端 dist（R5C 两口面板（eth2 为 USB 外接网卡））+ site.r5c.json + init 脚本
- 安装：解压后在路由器执行 ./install.sh（数据目录 /mnt/mmc0-1/apps/hl-home，SD 卡）
- 访问：http://192.168.6.1:4180 或 http://<Tailscale IP>:4180（仅局域网/Tailscale，WAN 由 fw4 拒绝；明文 HTTP 仅限可信内网）
- 首次需设管理密码（自己终端执行，见 install.sh 输出）
- 卸载：./uninstall.sh（保留数据）或 ./uninstall.sh --purge
- 不改拨号/防火墙/OpenClash 分流/现有六页；Wi-Fi 信号数据无（锐捷双 NAT 聚合）
