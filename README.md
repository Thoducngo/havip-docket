# Havip Docket

Hệ thống quản lý hồ sơ sáng chế (SC) và kiểu dáng công nghiệp (KDCN) của HAVIP Intellectual Property Co., Ltd.

- Một vỏ chung, hai module dữ liệu tách riêng: `app/modules/sc` và `app/modules/kdcn`
- Chạy chính thức trên NAS Synology bằng Docker (image `havipdocket-docket:nas-retention-20261117-r2`), cổng 19001, license online
- Dữ liệu hồ sơ nằm ngoài repo, tại volume runtime trên NAS (`/volume1/SangChe/Data/HavipDocket/runtime`) — repo này chỉ chứa mã nguồn và cấu hình triển khai (`Dockerfile`, `compose.yaml`)
- Bản chụp mã nguồn ngày 19/11/2026, tương ứng bản đang chạy production (đã đối chiếu hash các file giao diện với bản live trên NAS)

**Repo phải giữ Private** — mã nguồn chứa cơ chế license/kích hoạt nội bộ.
