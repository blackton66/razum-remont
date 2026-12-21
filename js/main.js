document.addEventListener('DOMContentLoaded', function() {
    
    // --- ЛОГИКА ГАЛЕРЕИ ---
    const filterBtns = document.querySelectorAll('.filter-btn');
    const galleryItems = document.querySelectorAll('.gallery-item');

    if (filterBtns.length > 0 && galleryItems.length > 0) {
        filterBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                // Убираем активный класс у всех
                filterBtns.forEach(b => b.classList.remove('active'));
                // Ставим активный текущему
                btn.classList.add('active');

                const category = btn.getAttribute('data-filter');

                galleryItems.forEach(item => {
                    if (category === 'all' || item.getAttribute('data-category') === category) {
                        item.style.display = 'block';
                    } else {
                        item.style.display = 'none';
                    }
                });
            });
        });
    }

    // --- ЛОГИКА ФОРМЫ КОНТАКТОВ ---
    const contactForm = document.getElementById('contactForm');
    const formMessage = document.getElementById('formMessage');

    if (contactForm) {
        contactForm.addEventListener('submit', function(e) {
            e.preventDefault(); // Останавливаем стандартную отправку

            // Получаем данные
            const name = document.getElementById('name').value;
            const phone = document.getElementById('phone').value;
            const service = document.getElementById('service').value;
            
            // Здесь можно добавить проверку заполнения полей
            
            // Имитация отправки (так как бэкенда пока нет)
            // В реальном проекте здесь будет fetch запрос к серверу или Telegram API
            showSuccess(name, phone, service);
        });
    }

    function showSuccess(name, phone, service) {
        if(formMessage) {
            formMessage.className = 'form-message success';
            formMessage.innerHTML = `<strong>Спасибо, ${name}!</strong><br>Заявка принята.<br>Мы перезвоним вам по номеру ${phone}.<br>(Услуга: ${service})`;
            formMessage.style.display = 'block';
            
            // Очищаем форму
            document.getElementById('contactForm').reset();
            
            // Прячем сообщение через 5 секунд
            setTimeout(() => {
                formMessage.style.display = 'none';
            }, 5000);
        }
    }
});